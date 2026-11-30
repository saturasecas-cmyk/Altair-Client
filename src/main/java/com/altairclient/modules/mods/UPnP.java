package com.altairclient.modules.mods;

import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Minimal UPnP-IGD client: opens ports on the home router so friends can reach a shared world. */
final class UPnP {

    private static String controlUrl;
    private static String serviceType;
    private static String localIp;

    private UPnP() {
    }

    /** Finds the router (SSDP). Returns false if there is no UPnP gateway. */
    static synchronized boolean discover() {
        if (controlUrl != null) {
            return true;
        }
        String[] targets = {
                "urn:schemas-upnp-org:device:InternetGatewayDevice:1",
                "urn:schemas-upnp-org:service:WANIPConnection:1",
                "upnp:rootdevice"
        };
        for (String st : targets) {
            try (DatagramSocket s = new DatagramSocket()) {
                s.setSoTimeout(1500);
                String msg = "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: " + st + "\r\n\r\n";
                byte[] b = msg.getBytes(StandardCharsets.US_ASCII);
                s.send(new DatagramPacket(b, b.length, InetAddress.getByName("239.255.255.250"), 1900));
                long end = System.currentTimeMillis() + 3000;
                while (System.currentTimeMillis() < end) {
                    byte[] buf = new byte[2048];
                    DatagramPacket p = new DatagramPacket(buf, buf.length);
                    try {
                        s.receive(p);
                    } catch (java.net.SocketTimeoutException e) {
                        break;
                    }
                    String resp = new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8);
                    Matcher m = Pattern.compile("(?im)^location:\\s*(\\S+)").matcher(resp);
                    if (m.find() && readDescription(m.group(1).trim())) {
                        return true;
                    }
                }
            } catch (Exception ignored) {
                // try the next target
            }
        }
        return false;
    }

    private static boolean readDescription(String location) {
        try {
            URL loc = new URL(location);
            String xml = http(loc, "GET", null, null);
            Matcher svc = Pattern.compile("<service>(.*?)</service>", Pattern.DOTALL).matcher(xml);
            while (svc.find()) {
                String block = svc.group(1);
                Matcher t = Pattern.compile("<serviceType>\\s*(urn:schemas-upnp-org:service:WAN(?:IP|PPP)Connection:\\d)\\s*</serviceType>").matcher(block);
                Matcher c = Pattern.compile("<controlURL>\\s*(.*?)\\s*</controlURL>", Pattern.DOTALL).matcher(block);
                if (t.find() && c.find()) {
                    serviceType = t.group(1);
                    controlUrl = new URL(loc, c.group(1)).toString();
                    try (DatagramSocket probe = new DatagramSocket()) {
                        probe.connect(InetAddress.getByName(loc.getHost()), 1900);
                        localIp = probe.getLocalAddress().getHostAddress();
                    }
                    return true;
                }
            }
        } catch (Exception ignored) {
            // not a usable gateway
        }
        return false;
    }

    private static String http(URL url, String method, String body, String soapAction) throws Exception {
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        c.setConnectTimeout(3000);
        c.setReadTimeout(4000);
        c.setRequestMethod(method);
        if (body != null) {
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "text/xml; charset=\"utf-8\"");
            c.setRequestProperty("SOAPAction", "\"" + soapAction + "\"");
            try (OutputStream o = c.getOutputStream()) {
                o.write(body.getBytes(StandardCharsets.UTF_8));
            }
        }
        if (c.getResponseCode() / 100 != 2) {
            throw new java.io.IOException("HTTP " + c.getResponseCode());
        }
        return new String(c.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
    }

    private static String soap(String action, String args) throws Exception {
        String body = "<?xml version=\"1.0\"?><s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body><u:" + action
                + " xmlns:u=\"" + serviceType + "\">" + args + "</u:" + action + "></s:Body></s:Envelope>";
        return http(new URL(controlUrl), "POST", body, serviceType + "#" + action);
    }

    static boolean map(int port, String proto, String description) {
        if (!discover()) {
            return false;
        }
        for (int lease : new int[] {0, 7200}) { // some routers refuse an unlimited lease
            try {
                soap("AddPortMapping", "<NewRemoteHost></NewRemoteHost><NewExternalPort>" + port + "</NewExternalPort><NewProtocol>" + proto
                        + "</NewProtocol><NewInternalPort>" + port + "</NewInternalPort><NewInternalClient>" + localIp
                        + "</NewInternalClient><NewEnabled>1</NewEnabled><NewPortMappingDescription>" + description
                        + "</NewPortMappingDescription><NewLeaseDuration>" + lease + "</NewLeaseDuration>");
                return true;
            } catch (Exception ignored) {
                // retry with another lease
            }
        }
        return false;
    }

    static void unmap(int port, String proto) {
        if (controlUrl == null) {
            return;
        }
        try {
            soap("DeletePortMapping", "<NewRemoteHost></NewRemoteHost><NewExternalPort>" + port + "</NewExternalPort><NewProtocol>" + proto + "</NewProtocol>");
        } catch (Exception ignored) {
            // best effort
        }
    }
}
