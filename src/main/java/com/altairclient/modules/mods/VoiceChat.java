package com.altairclient.modules.mods;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import javax.sound.sampled.AudioFormat;
import javax.sound.sampled.AudioSystem;
import javax.sound.sampled.DataLine;
import javax.sound.sampled.SourceDataLine;
import javax.sound.sampled.TargetDataLine;

import com.altairclient.AltairClient;
import com.altairclient.client.AltairKeyHandler;

import net.minecraft.client.Minecraft;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;

/**
 * Proximity voice chat over plain UDP (no Forge networking, no extra libraries).
 * The player who shares a world runs a small relay; everybody (host included) talks to it while holding the voice key.
 * The relay only forwards a voice frame to players in the same dimension within {@link #RANGE} blocks, with a volume
 * that falls off with distance. Audio is 16 kHz mono, 8-bit mu-law (about 16 KB/s per speaker).
 */
public final class VoiceChat {

    public static final double RANGE = 40.0;
    private static final int SAMPLES = 320; // 20 ms at 16 kHz
    private static final AudioFormat FORMAT = new AudioFormat(16000f, 16, 1, true, false);

    private static boolean enabled = true;

    // ---------- relay (host) ----------
    private static final class Peer {
        InetSocketAddress addr;
        long seen;
    }

    private record Pos(String dim, double x, double y, double z) {
    }

    private static final Map<String, Peer> peers = new ConcurrentHashMap<>();
    private static final Map<String, Pos> positions = new ConcurrentHashMap<>();
    private static DatagramSocket relay;
    private static volatile int relayPort;

    // ---------- client ----------
    private static final class Speaker {
        SourceDataLine line;
        int frames;
        long last;
    }

    private static final Map<String, Speaker> speakers = new ConcurrentHashMap<>();
    private static volatile boolean clientRun;
    private static volatile boolean ptt;
    private static volatile long lastPtt;
    private static DatagramSocket csock;
    private static String clientEndpoint;
    private static InetSocketAddress target;
    private static String myName = "";

    private VoiceChat() {
    }

    public static boolean isEnabled() {
        return enabled;
    }

    public static void toggle() {
        enabled = !enabled;
        if (!enabled) {
            stopClient();
        }
    }

    public static boolean isTalking() {
        return clientRun && ptt;
    }

    /** Names of the players heard in the last second (for a HUD). */
    public static List<String> speaking() {
        List<String> out = new ArrayList<>();
        long now = System.currentTimeMillis();
        speakers.forEach((n, s) -> {
            if (now - s.last < 1000) {
                out.add(n);
            }
        });
        return out;
    }

    // ==================== mu-law ====================

    private static byte enc(short pcm) {
        int s = pcm;
        int sign = (s >> 8) & 0x80;
        if (sign != 0) {
            s = -s;
        }
        if (s > 32635) {
            s = 32635;
        }
        s += 0x84;
        int exp = 7;
        for (int mask = 0x4000; (s & mask) == 0 && exp > 0; exp--, mask >>= 1) {
            // find the segment
        }
        int mant = (s >> (exp + 3)) & 0x0F;
        return (byte) ~(sign | (exp << 4) | mant);
    }

    private static short dec(byte u) {
        int b = ~u & 0xFF;
        int sign = b & 0x80;
        int exp = (b >> 4) & 7;
        int mant = b & 15;
        int s = ((mant << 3) + 0x84) << exp;
        s -= 0x84;
        return (short) (sign != 0 ? -s : s);
    }

    // ==================== relay (host side) ====================

    /** Starts the relay and returns its UDP port (0 if it could not start). */
    public static synchronized int startRelay() {
        if (relay != null) {
            return relayPort;
        }
        try {
            relay = new DatagramSocket(0);
            relayPort = relay.getLocalPort();
            DatagramSocket sock = relay;
            Thread t = new Thread(() -> relayLoop(sock), "Altair-VoiceRelay");
            t.setDaemon(true);
            t.start();
            return relayPort;
        } catch (Exception e) {
            AltairClient.LOGGER.warn("[Altair] Voice relay could not start", e);
            relay = null;
            return 0;
        }
    }

    public static synchronized void stopRelay() {
        if (relay != null) {
            relay.close();
            relay = null;
        }
        relayPort = 0;
        peers.clear();
        positions.clear();
    }

    public static int relayPort() {
        return relayPort;
    }

    /** Called every few ticks by the host: snapshot of where every player is. */
    public static void updatePositions(MinecraftServer server) {
        try {
            Map<String, Pos> now = new ConcurrentHashMap<>();
            for (ServerPlayer p : new ArrayList<>(server.getPlayerList().getPlayers())) {
                now.put(p.getName().getString().toLowerCase(Locale.ROOT), new Pos(String.valueOf(p.level().dimension()), p.getX(), p.getY(), p.getZ()));
            }
            positions.keySet().retainAll(now.keySet());
            positions.putAll(now);
        } catch (RuntimeException ignored) {
            // the list changed while reading: next snapshot will be fine
        }
    }

    private static void relayLoop(DatagramSocket sock) {
        byte[] buf = new byte[1500];
        while (!sock.isClosed()) {
            try {
                DatagramPacket p = new DatagramPacket(buf, buf.length);
                sock.receive(p);
                int len = p.getLength();
                if (len < 3) {
                    continue;
                }
                int type = buf[0];
                int nl = buf[1] & 0xFF;
                if (nl < 1 || nl > 16 || 2 + nl > len) {
                    continue;
                }
                String name = new String(buf, 2, nl, StandardCharsets.UTF_8).toLowerCase(Locale.ROOT);
                Pos from = positions.get(name);
                if (from == null) {
                    continue; // not in the world
                }
                InetSocketAddress addr = (InetSocketAddress) p.getSocketAddress();
                long now = System.currentTimeMillis();
                Peer peer = peers.computeIfAbsent(name, k -> new Peer());
                if (peer.addr == null || now - peer.seen > 6000 || peer.addr.equals(addr)) {
                    peer.addr = addr; // first one wins while it is alive: nobody can hijack a talking player
                    peer.seen = now;
                } else {
                    continue;
                }
                if (type != 1 || len != 2 + nl + SAMPLES) {
                    continue; // hello / keep-alive
                }
                for (Map.Entry<String, Peer> e : peers.entrySet()) {
                    if (e.getKey().equals(name) || now - e.getValue().seen > 6000 || e.getValue().addr == null) {
                        continue;
                    }
                    Pos to = positions.get(e.getKey());
                    if (to == null || !to.dim().equals(from.dim())) {
                        continue;
                    }
                    double d = Math.sqrt(Math.pow(to.x() - from.x(), 2) + Math.pow(to.y() - from.y(), 2) + Math.pow(to.z() - from.z(), 2));
                    if (d > RANGE) {
                        continue;
                    }
                    int vol = (int) Math.round(255 * Math.pow(1 - d / RANGE, 1.3));
                    byte[] out = new byte[1 + 1 + nl + 1 + SAMPLES];
                    out[0] = 2;
                    out[1] = (byte) nl;
                    System.arraycopy(buf, 2, out, 2, nl);
                    out[2 + nl] = (byte) vol;
                    System.arraycopy(buf, 2 + nl, out, 3 + nl, SAMPLES);
                    sock.send(new DatagramPacket(out, out.length, e.getValue().addr));
                }
            } catch (Exception e) {
                if (sock.isClosed()) {
                    return;
                }
            }
        }
    }

    // ==================== client ====================

    /** Runs every client tick. Connects to the relay when you are in a shared world and have voice on. */
    public static void tick(Minecraft mc) {
        boolean inWorld = mc.player != null && mc.level != null;
        String ep = null;
        if (inWorld && enabled) {
            if (ShareWorld.voicePort() > 0) {
                ep = "127.0.0.1:" + ShareWorld.voicePort();
            } else {
                String prop = System.getProperty("altair.voice");
                if (prop != null && prop.contains(":")) {
                    ep = prop.trim();
                }
            }
        }
        if (ep == null) {
            stopClient();
            return;
        }
        if (!clientRun || !ep.equals(clientEndpoint)) {
            startClient(ep, mc.player.getName().getString());
        }
        boolean down = mc.gui.screen() == null && AltairKeyHandler.VOICE_KEY.isDown();
        ptt = down;
        if (down) {
            lastPtt = System.currentTimeMillis();
        }
    }

    private static synchronized void startClient(String endpoint, String name) {
        stopClient();
        try {
            int i = endpoint.lastIndexOf(':');
            target = new InetSocketAddress(InetAddress.getByName(endpoint.substring(0, i)), Integer.parseInt(endpoint.substring(i + 1)));
            csock = new DatagramSocket();
            csock.setSoTimeout(500);
            clientEndpoint = endpoint;
            myName = name;
            clientRun = true;
            Thread rx = new Thread(() -> receiveLoop(csock), "Altair-VoiceRx");
            rx.setDaemon(true);
            rx.start();
            Thread mic = new Thread(VoiceChat::micLoop, "Altair-VoiceMic");
            mic.setDaemon(true);
            mic.start();
        } catch (Exception e) {
            AltairClient.LOGGER.warn("[Altair] Voice could not connect to {}", endpoint, e);
            clientRun = false;
        }
    }

    public static synchronized void stopClient() {
        clientRun = false;
        ptt = false;
        clientEndpoint = null;
        if (csock != null) {
            csock.close();
            csock = null;
        }
        for (Speaker s : speakers.values()) {
            closeSpeaker(s);
        }
        speakers.clear();
    }

    private static byte[] header(int type) {
        byte[] n = myName.getBytes(StandardCharsets.UTF_8);
        byte[] out = new byte[2 + n.length];
        out[0] = (byte) type;
        out[1] = (byte) n.length;
        System.arraycopy(n, 0, out, 2, n.length);
        return out;
    }

    private static void receiveLoop(DatagramSocket sock) {
        byte[] buf = new byte[1500];
        long hello = 0;
        while (clientRun && !sock.isClosed()) {
            try {
                long now = System.currentTimeMillis();
                if (now - hello > 2000) {
                    hello = now;
                    byte[] h = header(0);
                    sock.send(new DatagramPacket(h, h.length, target));
                    speakers.entrySet().removeIf(e -> {
                        if (System.currentTimeMillis() - e.getValue().last > 5000) {
                            closeSpeaker(e.getValue());
                            return true;
                        }
                        return false;
                    });
                }
                DatagramPacket p = new DatagramPacket(buf, buf.length);
                sock.receive(p);
                if (p.getLength() < 4 || buf[0] != 2) {
                    continue;
                }
                int nl = buf[1] & 0xFF;
                if (p.getLength() != 3 + nl + SAMPLES) {
                    continue;
                }
                String from = new String(buf, 2, nl, StandardCharsets.UTF_8);
                int vol = buf[2 + nl] & 0xFF;
                play(from, vol, buf, 3 + nl);
            } catch (java.net.SocketTimeoutException ignored) {
                // loop: send keep-alives
            } catch (Exception e) {
                if (sock.isClosed()) {
                    return;
                }
            }
        }
    }

    private static void play(String from, int vol, byte[] data, int off) {
        Speaker sp = speakers.computeIfAbsent(from, k -> new Speaker());
        sp.last = System.currentTimeMillis();
        try {
            if (sp.line == null) {
                SourceDataLine l = (SourceDataLine) AudioSystem.getLine(new DataLine.Info(SourceDataLine.class, FORMAT));
                l.open(FORMAT, 8000); // 250 ms
                sp.line = l;
                sp.frames = 0;
            }
            byte[] pcm = new byte[SAMPLES * 2];
            double gain = vol / 255.0;
            for (int i = 0; i < SAMPLES; i++) {
                int v = (int) (dec(data[off + i]) * gain);
                pcm[i * 2] = (byte) v;
                pcm[i * 2 + 1] = (byte) (v >> 8);
            }
            if (sp.line.available() >= pcm.length) {
                sp.line.write(pcm, 0, pcm.length);
            }
            if (++sp.frames == 3) { // small jitter buffer before the first sound
                sp.line.start();
            }
        } catch (Exception e) {
            // no audio device: voice just stays silent
        }
    }

    private static void closeSpeaker(Speaker s) {
        try {
            if (s.line != null) {
                s.line.stop();
                s.line.close();
            }
        } catch (RuntimeException ignored) {
            // already closed
        }
        s.line = null;
    }

    private static void micLoop() {
        TargetDataLine line = null;
        byte[] pcm = new byte[SAMPLES * 2];
        while (clientRun) {
            long now = System.currentTimeMillis();
            boolean want = ptt || now - lastPtt < 3000;
            try {
                if (want && line == null) {
                    line = (TargetDataLine) AudioSystem.getLine(new DataLine.Info(TargetDataLine.class, FORMAT));
                    line.open(FORMAT, 6400);
                    line.start();
                } else if (!want && line != null) {
                    line.stop();
                    line.close();
                    line = null;
                }
                if (line == null) {
                    Thread.sleep(30);
                    continue;
                }
                int n = 0;
                while (n < pcm.length && clientRun) {
                    int r = line.read(pcm, n, pcm.length - n);
                    if (r <= 0) {
                        break;
                    }
                    n += r;
                }
                if (n < pcm.length || !ptt) {
                    continue; // keep draining so the line never stalls
                }
                byte[] h = header(1);
                byte[] out = new byte[h.length + SAMPLES];
                System.arraycopy(h, 0, out, 0, h.length);
                for (int i = 0; i < SAMPLES; i++) {
                    out[h.length + i] = enc((short) ((pcm[i * 2] & 0xFF) | (pcm[i * 2 + 1] << 8)));
                }
                DatagramSocket s = csock;
                if (s != null) {
                    s.send(new DatagramPacket(out, out.length, target));
                }
            } catch (Exception e) {
                if (line != null) {
                    line.close();
                    line = null;
                }
                try {
                    Thread.sleep(500); // no microphone / permission: retry later
                } catch (InterruptedException ie) {
                    return;
                }
            }
        }
        if (line != null) {
            line.stop();
            line.close();
        }
    }
}
