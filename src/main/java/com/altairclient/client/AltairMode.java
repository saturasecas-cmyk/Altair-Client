package com.altairclient.client;

/**
 * Which part of the mod menu is available. The launcher sets -Daltair.mode to one of
 * {@code all}, {@code mods} (everything except Hacks) or {@code hacks} (only Hacks and Settings).
 */
public final class AltairMode {

    private static final String MODE = System.getProperty("altair.mode", "all").toLowerCase(java.util.Locale.ROOT);

    private AltairMode() {
    }

    public static boolean shows(AltairScreen.Section section) {
        switch (MODE) {
            case "mods":
                return section != AltairScreen.Section.HACKS;
            case "hacks":
                return section == AltairScreen.Section.HACKS || section == AltairScreen.Section.SETTINGS;
            default:
                return true;
        }
    }

    public static AltairScreen.Section firstSection() {
        for (AltairScreen.Section s : AltairScreen.Section.values()) {
            if (shows(s)) {
                return s;
            }
        }
        return AltairScreen.Section.SETTINGS;
    }
}
