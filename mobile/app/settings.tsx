import { useState } from "react";
import {
  Alert,
  Linking,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { colors, fonts } from "@/lib/theme";
import { getSetting, setSetting } from "@/lib/db";
import * as repo from "@/lib/repo";
import * as tmdb from "@/lib/tmdb";
import { parseImportFiles, type ImportFile } from "@/lib/importer";
import { runImport, type ImportProgress } from "@/lib/importRunner";
import {
  exportAndShare,
  parseBackup,
  restoreBackup,
  type RestoreProgress,
} from "@/lib/backup";
import {
  notificationsEnabled,
  rescheduleAll,
  sendTestNotification,
  setNotificationsEnabled,
} from "@/lib/notifications";
import { useAuth } from "@/lib/social/auth";
import { deleteAccount } from "@/lib/social/api";
import { replayOnboarding } from "@/lib/onboarding";
import { alwaysShowSpoilers, setAlwaysShowSpoilers } from "@/lib/spoilers";
import { PRIVACY_URL, SUPPORT_URL, TERMS_URL } from "@/lib/legal";
import {
  SEASON_ALERT_OPTIONS,
  seasonAlertPrefs,
  type SeasonAlertKind,
} from "@/lib/season-alert-prefs";

export default function SettingsScreen() {
  return (
    <ScrollView contentContainerStyle={{ padding: 14, gap: 12 }}>
      <NotificationsSection />
      <SpoilerSection />
      <ImportSection />
      <BackupSection />
      <TmdbSection />
      <SyncSection />
      <IntroSection />
      <LegalSection />
      <AccountSection />
    </ScrollView>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <View
      style={{
        backgroundColor: colors.surface,
        borderRadius: 18,
        borderWidth: 1,
        borderColor: colors.line,
        padding: 16,
        gap: 10,
      }}
    >
      <Text style={{ color: colors.fg, fontFamily: fonts.display, fontSize: 15 }}>
        {title}
      </Text>
      {children}
    </View>
  );
}

function Button({
  label,
  onPress,
  primary = false,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={{
        alignSelf: "flex-start",
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderRadius: 10,
        backgroundColor: primary ? colors.accent : "transparent",
        borderWidth: primary ? 0 : 1,
        borderColor: colors.line,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text
        style={{
          color: primary ? colors.ink : colors.muted,
          fontWeight: "700",
          fontSize: 13,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const bodyText = { color: colors.muted, fontSize: 12, lineHeight: 18 } as const;

/* ------------------------------------------------------------ notifications */

function NotificationsSection() {
  const [enabled, setEnabled] = useState(notificationsEnabled());
  const [seasons, setSeasons] = useState(() => seasonAlertPrefs(getSetting));
  const [message, setMessage] = useState<string | null>(null);

  const toggle = async (on: boolean) => {
    const ok = await setNotificationsEnabled(on);
    if (on && !ok) {
      setMessage(
        "Notifications are blocked for TV App. Allow them in iOS Settings, then Notifications."
      );
      setEnabled(false);
      return;
    }
    setMessage(
      on
        ? "You'll be notified when a new episode airs, and when a new season is announced, a week away, or out."
        : null
    );
    setEnabled(on);
  };

  const toggleSeason = async (kind: SeasonAlertKind, on: boolean) => {
    const option = SEASON_ALERT_OPTIONS.find((row) => row.kind === kind);
    if (!option) return;
    setSetting(option.setting, on ? "1" : "0");
    setSeasons(seasonAlertPrefs(getSetting));
    await rescheduleAll();
  };

  return (
    <Section title="Notifications">
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Text style={{ ...bodyText, flex: 1, paddingRight: 12 }}>
          Get notified when a new episode of a show you follow airs. Season
          alerts below are on by default. Archived shows stay quiet. Permission
          is asked when you turn this on, not when you first open the app.
        </Text>
        <Switch
          value={enabled}
          onValueChange={(v) => void toggle(v)}
          trackColor={{ true: colors.accent, false: colors.overlay }}
          thumbColor={colors.ink}
          accessibilityLabel="Episode notifications"
        />
      </View>
      {enabled &&
        SEASON_ALERT_OPTIONS.map((option) => (
          <View
            key={option.kind}
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <Text style={{ ...bodyText, flex: 1, paddingRight: 12 }}>
              {option.label}
            </Text>
            <Switch
              value={seasons[option.kind]}
              onValueChange={(value) => void toggleSeason(option.kind, value)}
              trackColor={{ true: colors.accent, false: colors.overlay }}
              thumbColor={colors.ink}
              accessibilityLabel={option.label}
            />
          </View>
        ))}
      {enabled && (
        <Button
          label="Send test notification"
          onPress={() => {
            void sendTestNotification();
            setMessage("Test scheduled. It should pop up in a few seconds.");
          }}
        />
      )}
      {message && <Text style={bodyText}>{message}</Text>}
    </Section>
  );
}

/* ----------------------------------------------------------------- spoilers */

function SpoilerSection() {
  const [on, setOn] = useState(alwaysShowSpoilers());

  const toggle = (v: boolean) => {
    setAlwaysShowSpoilers(v);
    setOn(v);
  };

  return (
    <Section title="Spoilers">
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Text style={{ ...bodyText, flex: 1, paddingRight: 12 }}>
          Always show comments and the best-character vote. Off by default, so
          both stay hidden until you&apos;ve marked that episode watched — you
          can still reveal either one from the episode itself.
        </Text>
        <Switch
          value={on}
          onValueChange={toggle}
          trackColor={{ true: colors.accent, false: colors.overlay }}
          thumbColor={colors.ink}
        />
      </View>
    </Section>
  );
}

/* ------------------------------------------------------------------- import */

function ImportSection() {
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pickAndImport = async () => {
    setError(null);
    const picked = await DocumentPicker.getDocumentAsync({
      type: ["application/zip", "text/csv", "text/comma-separated-values", "*/*"],
      multiple: true,
      copyToCacheDirectory: true,
    });
    if (picked.canceled) return;

    setRunning(true);
    try {
      const files: ImportFile[] = [];
      for (const asset of picked.assets) {
        const file = new File(asset.uri);
        if (asset.name.toLowerCase().endsWith(".zip")) {
          files.push({ name: asset.name, bytes: await file.bytes() });
        } else {
          files.push({ name: asset.name, text: await file.text() });
        }
      }
      const parsed = await parseImportFiles(files);
      if (parsed.shows.length === 0) {
        setError(
          parsed.warnings.join(" ") ||
            "No shows found in that file. Expected a TV Time export (zip or CSV)."
        );
        return;
      }
      await runImport(parsed.shows, setProgress);
      await rescheduleAll();
    } catch (err) {
      setError(`Import failed: ${(err as Error).message}`);
    } finally {
      setRunning(false);
    }
  };

  return (
    <Section title="Import from TV Time">
      <Text style={bodyText}>
        Pick the data export from the original TV Time app (the zip, or CSVs
        inside it) — from the Files app, iCloud Drive, or wherever you saved
        it. Followed shows and watched episodes carry over.
      </Text>
      <Button
        label={running ? "Importing…" : "Choose export file"}
        primary
        disabled={running}
        onPress={() => void pickAndImport()}
      />
      {progress && (
        <View style={{ gap: 6 }}>
          <View
            style={{
              height: 5,
              borderRadius: 3,
              backgroundColor: colors.overlay,
              overflow: "hidden",
            }}
          >
            <View
              style={{
                width: `${Math.round(progress.progress * 100)}%`,
                height: "100%",
                backgroundColor: colors.accent,
              }}
            />
          </View>
          <Text style={bodyText}>{progress.message}</Text>
          {progress.showsFailed.length > 0 && (
            <Text style={{ ...bodyText, color: colors.faint }}>
              Not matched: {progress.showsFailed.join(", ")}
            </Text>
          )}
        </View>
      )}
      {error && (
        <Text style={{ ...bodyText, color: colors.danger }}>{error}</Text>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------- backup */

function BackupSection() {
  const [exporting, setExporting] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [progress, setProgress] = useState<RestoreProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  const doExport = async () => {
    setError(null);
    setExporting(true);
    try {
      await exportAndShare();
    } catch (err) {
      setError(`Export failed: ${(err as Error).message}`);
    } finally {
      setExporting(false);
    }
  };

  const doRestore = async () => {
    setError(null);
    const picked = await DocumentPicker.getDocumentAsync({
      type: ["application/json", "*/*"],
      copyToCacheDirectory: true,
    });
    if (picked.canceled) return;
    setRestoring(true);
    setProgress(null);
    try {
      const file = new File(picked.assets[0].uri);
      const backup = parseBackup(await file.text());
      await restoreBackup(backup, setProgress);
      await rescheduleAll();
    } catch (err) {
      setError(`Restore failed: ${(err as Error).message}`);
    } finally {
      setRestoring(false);
    }
  };

  return (
    <Section title="Backup & restore">
      <Text style={bodyText}>
        Your library lives on this device. Export a backup file (shows, watch
        dates, ratings, notes) to the Files app or iCloud Drive — and restore
        it on a new phone. Restoring never removes anything you've already
        watched here.
      </Text>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button
          label={exporting ? "Exporting…" : "Export backup"}
          primary
          disabled={exporting || restoring}
          onPress={() => void doExport()}
        />
        <Button
          label={restoring ? "Restoring…" : "Restore from backup"}
          disabled={exporting || restoring}
          onPress={() => void doRestore()}
        />
      </View>
      {progress && (
        <View style={{ gap: 6 }}>
          <View
            style={{
              height: 5,
              borderRadius: 3,
              backgroundColor: colors.overlay,
              overflow: "hidden",
            }}
          >
            <View
              style={{
                width: `${Math.round(progress.progress * 100)}%`,
                height: "100%",
                backgroundColor: colors.accent,
              }}
            />
          </View>
          <Text style={bodyText}>{progress.message}</Text>
          {progress.failedShows.length > 0 && (
            <Text style={{ ...bodyText, color: colors.faint }}>
              Couldn't restore: {progress.failedShows.join(", ")}
            </Text>
          )}
        </View>
      )}
      {error && (
        <Text style={{ ...bodyText, color: colors.danger }}>{error}</Text>
      )}
    </Section>
  );
}

/* --------------------------------------------------------------------- TMDB */

function TmdbSection() {
  const [key, setKey] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const configured = Boolean(getSetting("tmdb_api_key"));

  const save = async () => {
    setSaving(true);
    setMessage(null);
    const trimmed = key.trim();
    const ok = await tmdb.testKey(trimmed);
    if (ok) {
      setSetting("tmdb_api_key", trimmed);
      setMessage("Saved — key verified with TMDB.");
      setKey("");
    } else {
      setMessage("TMDB rejected that key — double-check it and try again.");
    }
    setSaving(false);
  };

  return (
    <Section title="TMDB artwork & episode matching (optional)">
      <Text style={bodyText}>
        Add a free API key from themoviedb.org for higher-quality posters and
        exact episode matching when importing classic TV Time exports.
      </Text>
      <TextInput
        value={key}
        onChangeText={setKey}
        placeholder={
          configured ? "Configured — paste to replace" : "Paste your TMDB API key…"
        }
        placeholderTextColor={colors.faint}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
        style={{
          backgroundColor: colors.raised,
          borderWidth: 1,
          borderColor: colors.line,
          borderRadius: 10,
          paddingHorizontal: 12,
          paddingVertical: 10,
          color: colors.fg,
          fontSize: 13,
        }}
      />
      <Button
        label={saving ? "Verifying…" : "Save key"}
        primary
        disabled={saving || key.trim() === ""}
        onPress={() => void save()}
      />
      {message && <Text style={bodyText}>{message}</Text>}
    </Section>
  );
}

/* -------------------------------------------------------------------- legal */

/**
 * App Store 1.2: the EULA and privacy policy have to be reachable from inside
 * the app, not only from the store listing. Sits above the delete-account block
 * so the two review-facing sections stay together at the bottom.
 */
function LegalSection() {
  return (
    <Section title="Legal">
      <Text style={bodyText}>
        The terms you agree to by signing in, plus where to get help. Each one
        opens in your browser.
      </Text>
      <LegalLink label="Privacy Policy" url={PRIVACY_URL} />
      <LegalLink label="Terms of Use" url={TERMS_URL} />
      <LegalLink label="Support" url={SUPPORT_URL} />
    </Section>
  );
}

/* -------------------------------------------------------------------- intro */

function IntroSection() {
  return (
    <Section title="Intro">
      <Text style={bodyText}>
        The three-screen tour from your first launch, including finding friends
        from your contacts. Replaying it returns you to the Watch Next tab.
      </Text>
      <Button label="Show the intro again" onPress={replayOnboarding} />
    </Section>
  );
}

function LegalLink({ label, url }: { label: string; url: string }) {
  return (
    <Pressable
      onPress={() => void Linking.openURL(url)}
      hitSlop={6}
      accessibilityRole="link"
      accessibilityLabel={`${label} — opens in your browser`}
    >
      <Text style={{ color: colors.accent, fontSize: 13, fontWeight: "600" }}>
        {label}
      </Text>
    </Pressable>
  );
}

/* ------------------------------------------------------------------ account */

/**
 * App Store 5.1.1(v): in-app account deletion, double-confirmed. Lives at the
 * bottom of Settings — a destructive rarity shouldn't sit on the Profile card.
 */
function AccountSection() {
  const { ready, configured, session } = useAuth();
  const [busy, setBusy] = useState(false);

  if (!configured || !ready || !session) return null;

  const runDelete = async () => {
    setBusy(true);
    const ok = await deleteAccount();
    setBusy(false);
    if (!ok) {
      Alert.alert(
        "Couldn't delete account",
        "Check your connection and try again."
      );
    }
  };

  const confirmAgain = () =>
    Alert.alert("Are you sure?", "There is no way to undo this.", [
      { text: "Keep my account", style: "cancel" },
      {
        text: "Yes, delete everything",
        style: "destructive",
        onPress: () => void runDelete(),
      },
    ]);

  const confirmDelete = () =>
    Alert.alert(
      "Delete account?",
      "This permanently removes your profile, follows, shared watch history, comments, photos, and votes from TV App's servers. Your on-device library stays.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Delete forever", style: "destructive", onPress: confirmAgain },
      ]
    );

  return (
    <Section title="Account">
      <Pressable
        onPress={confirmDelete}
        disabled={busy}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel="Delete account"
        style={{ opacity: busy ? 0.5 : 1 }}
      >
        <Text style={{ color: colors.danger, fontSize: 12, fontWeight: "600" }}>
          {busy ? "Deleting account…" : "Delete account…"}
        </Text>
        <Text style={{ color: colors.faint, fontSize: 11, marginTop: 2 }}>
          Permanently removes your profile and everything you&apos;ve shared.
        </Text>
      </Pressable>
    </Section>
  );
}

/* --------------------------------------------------------------------- sync */

function SyncSection() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const sync = async () => {
    setBusy(true);
    setMessage("Refreshing all shows from TVmaze…");
    try {
      const result = await repo.syncStaleShows(0, { concurrency: 4 });
      await rescheduleAll();
      setMessage(
        `Done — ${result.synced} shows refreshed${
          result.failed ? `, ${result.failed} failed` : ""
        }.`
      );
    } catch {
      Alert.alert("Sync failed", "Check your connection and try again.");
      setMessage(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Data sync">
      <Text style={bodyText}>
        Air dates refresh automatically on launch and in the background.
        Force a full refresh here.
      </Text>
      <Button
        label={busy ? "Syncing…" : "Sync all shows now"}
        onPress={() => void sync()}
        disabled={busy}
      />
      {message && <Text style={bodyText}>{message}</Text>}
    </Section>
  );
}
