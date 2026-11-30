package com.altairclient.modules.mods;

import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

import com.altairclient.AltairClient;
import com.altairclient.client.AltairConfig;

import net.minecraft.client.Minecraft;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.client.server.IntegratedServer;

/**
 * Share World: opens your single-player world to the friends of the Altair Launcher.
 * It publishes the world (like "Open to LAN"), opens the game port and a voice port with UPnP, and writes
 * altair-share.json for the launcher, which tells your friends. Only players listed in altair-friends.json
 * (written by the launcher) can stay in the world.
 */
public final class ShareWorld {

    private static boolean enabled = false;
    private static volatile boolean working;
    private static volatile boolean active;
    private static volatile int port;
    private static volatile int voice;
    private static boolean upnpGame;
    private static boolean upnpVoice;
    private static int ticks;
    private static Set<String> friends = new HashSet<>();
    private static long friendsLoaded;

    private ShareWorld() {
    }

    public static boolean isEnabled() {
        return enabled;
    }

    public static void toggle() {
        enabled = !enabled;
        if (!enabled) {
            stop();
        }
    }

    public static int voicePort() {
        return active ? voice : 0;
    }

    private static Path shareFile() {
        return AltairConfig.sharedDir().resolve("altair-share.json");
    }

    private static void say(Minecraft mc, String text) {
        if (mc.player != null) {
            mc.player.sendSystemMessage(Component.literal("[Altair] " + text));
        }
    }

    /** Runs every client tick (also with a screen open). */
    public static void tick(Minecraft mc) {
        IntegratedServer srv = mc.getSingleplayerServer();
        if (srv == null || mc.player == null) {
            if (active || working) {
                stop();
            }
            return;
        }
        if (!enabled) {
            return;
        }
        if (!active && !working) {
            start(mc, srv);
            return;
        }
        if (active && ++ticks % 20 == 0) {
            VoiceChat.updatePositions(srv);
            enforceFriends(srv);
        } else if (active && ticks % 5 == 0) {
            VoiceChat.updatePositions(srv);
        }
    }

    private static void start(Minecraft mc, IntegratedServer srv) {
        working = true;
        try {
            int gamePort;
            if (srv.isPublished()) {
                gamePort = srv.getPort();
            } else {
                try (ServerSocket s = new ServerSocket(0)) {
                    gamePort = s.getLocalPort();
                }
                if (!publish(srv, gamePort)) {
                    working = false;
                    enabled = false;
                    say(mc, "Could not open the world to friends.");
                    return;
                }
            }
            int voicePort = VoiceChat.startRelay();
            final int gp = gamePort;
            Thread t = new Thread(() -> {
                boolean g = UPnP.map(gp, "TCP", "Altair world");
                boolean v = voicePort > 0 && UPnP.map(voicePort, "UDP", "Altair voice");
                mc.execute(() -> finishStart(mc, gp, voicePort, g, v));
            }, "Altair-UPnP");
            t.setDaemon(true);
            t.start();
        } catch (Exception e) {
            AltairClient.LOGGER.warn("[Altair] Share World failed", e);
            working = false;
            enabled = false;
            say(mc, "Could not share the world: " + e.getMessage());
        }
    }

    /** 26.x replaced publishServer(GameType, cheats, port) with a MultiplayerScope: pick the LAN scope by reflection. */
    private static boolean publish(IntegratedServer srv, int gamePort) throws Exception {
        for (java.lang.reflect.Method m : IntegratedServer.class.getMethods()) {
            Class<?>[] pt = m.getParameterTypes();
            if (m.getName().equals("publishServer") && pt.length == 2 && pt[0].isEnum() && pt[1] == int.class) {
                Object scope = null;
                for (Object c : pt[0].getEnumConstants()) {
                    String n = c.toString().toUpperCase(Locale.ROOT);
                    if (n.contains("LAN") && scope == null) {
                        scope = c;
                    }
                }
                if (scope == null) {
                    scope = pt[0].getEnumConstants()[0];
                }
                AltairClient.LOGGER.info("[Altair] Publishing world with scope {}", scope);
                return (Boolean) m.invoke(srv, scope, gamePort);
            }
        }
        return false;
    }

    private static void finishStart(Minecraft mc, int gamePort, int voicePort, boolean g, boolean v) {
        working = false;
        if (mc.getSingleplayerServer() == null) {
            UPnP.unmap(gamePort, "TCP");
            UPnP.unmap(voicePort, "UDP");
            return;
        }
        port = gamePort;
        voice = voicePort;
        upnpGame = g;
        upnpVoice = v;
        active = true;
        try {
            String json = "{\"port\":" + port + ",\"voice\":" + voice + ",\"upnp\":" + (g ? "true" : "false") + "}";
            Files.createDirectories(shareFile().getParent());
            Files.write(shareFile(), json.getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) {
            AltairClient.LOGGER.warn("[Altair] Could not write altair-share.json", e);
        }
        if (g) {
            say(mc, "World shared. Friends can join from the Altair Launcher (Friends > Join). Hold the voice key to talk to nearby players.");
        } else {
            say(mc, "Your router did not accept UPnP, so friends will connect through the Altair relay (a bit slower). Keep the Altair Launcher open.");
        }
    }

    public static synchronized void stop() {
        boolean was = active;
        active = false;
        working = false;
        VoiceChat.stopRelay();
        if (was) {
            if (upnpGame) {
                UPnP.unmap(port, "TCP");
            }
            if (upnpVoice) {
                UPnP.unmap(voice, "UDP");
            }
        }
        upnpGame = false;
        upnpVoice = false;
        try {
            Files.deleteIfExists(shareFile());
        } catch (Exception ignored) {
            // nothing to delete
        }
    }

    /** Kicks everybody who is neither the host nor in the friends list the launcher wrote. */
    private static void enforceFriends(MinecraftServer srv) {
        try {
            Path f = AltairConfig.sharedDir().resolve("altair-friends.json");
            long mod = Files.exists(f) ? Files.getLastModifiedTime(f).toMillis() : 0;
            if (mod != friendsLoaded) {
                friendsLoaded = mod;
                Set<String> set = new HashSet<>();
                if (mod != 0) {
                    String raw = Files.readString(f, StandardCharsets.UTF_8);
                    for (String n : raw.replace("[", "").replace("]", "").replace("\"", "").split(",")) {
                        if (!n.isBlank()) {
                            set.add(n.trim().toLowerCase(Locale.ROOT));
                        }
                    }
                }
                friends = set;
            }
            String host = Minecraft.getInstance().player == null ? "" : Minecraft.getInstance().player.getName().getString().toLowerCase(Locale.ROOT);
            for (ServerPlayer p : new java.util.ArrayList<>(srv.getPlayerList().getPlayers())) {
                String n = p.getName().getString().toLowerCase(Locale.ROOT);
                if (!n.equals(host) && !friends.contains(n)) {
                    p.connection.disconnect(Component.literal("Only friends of the host can join (Altair Share World)."));
                }
            }
        } catch (Exception ignored) {
            // retry on the next pass
        }
    }
}
