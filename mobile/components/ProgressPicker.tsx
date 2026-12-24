import { useEffect, useMemo, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";
import Bouncy from "@/components/Bouncy";
import * as repo from "@/lib/repo";
import * as mirror from "@/lib/social/mirror";
import { epCode } from "@/lib/format";
import { pickSeasons, type PickSeason } from "@/lib/progress-pick";
import { colors, fonts, radius } from "@/lib/theme";

/**
 * "Where are you up to?" Asked once, right after a show is added, so a show
 * you are halfway through does not start at S01E01 and bury Watch Next under
 * episodes you saw years ago. Before this, long-press on an episode was the
 * only way to set progress, and few people find it.
 *
 * Writes go through the same repo calls as the show screen's bulk actions,
 * and reconcile silently: filling in a backlog is library maintenance, not
 * forty feed entries for friends.
 *
 * `onClose(changed)` tells the caller whether anything was marked, so it can
 * reload. Dismissing in any way means "from the beginning".
 */
export default function ProgressPicker({
  showId,
  showName,
  onClose,
}: {
  showId: number | null;
  showName?: string;
  onClose: (changed: boolean) => void;
}) {
  const insets = useSafeAreaInsets();
  const [seasons, setSeasons] = useState<PickSeason[]>([]);
  const [season, setSeason] = useState(1);
  const [episodeId, setEpisodeId] = useState<number | null>(null);
  const grid = useRef<ScrollView>(null);

  useEffect(() => {
    if (showId == null) return;
    const list = pickSeasons(repo.getEpisodes(showId));
    setSeasons(list);
    const first = list[0];
    setSeason(first?.season ?? 1);
    setEpisodeId(first?.episodes[0]?.id ?? null);
  }, [showId]);

  const current = useMemo(
    () => seasons.find((s) => s.season === season) ?? null,
    [seasons, season]
  );
  const picked = current?.episodes.find((e) => e.id === episodeId) ?? null;

  const chooseSeason = (s: PickSeason) => {
    void Haptics.selectionAsync();
    setSeason(s.season);
    // Last episode of the season: someone jumping to season 3 has most often
    // finished it, and moving back is one tap.
    setEpisodeId(s.episodes[s.episodes.length - 1]?.id ?? null);
    // Long seasons scroll inside the grid; keep that last episode in view.
    requestAnimationFrame(() => grid.current?.scrollToEnd({ animated: false }));
  };

  const finish = (write: (id: number) => void) => {
    if (showId == null) return;
    write(showId);
    mirror.reconcileShow(showId);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    onClose(true);
  };

  const upTo = () => {
    if (episodeId == null) return;
    finish((id) => repo.markUpTo(id, episodeId));
  };
  const allCaughtUp = () => finish((id) => repo.markShow(id, true));

  return (
    <Modal
      visible={showId != null}
      animationType="slide"
      transparent
      onRequestClose={() => onClose(false)}
    >
      <Pressable
        style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.6)" }}
        onPress={() => onClose(false)}
        accessibilityRole="button"
        accessibilityLabel="Start from the beginning"
      />
      <View
        style={{
          backgroundColor: colors.surface,
          borderTopLeftRadius: radius.xl,
          borderTopRightRadius: radius.xl,
          borderTopWidth: 1,
          borderColor: colors.lineStrong,
          paddingTop: 22,
          paddingBottom: insets.bottom + 18,
          gap: 16,
        }}
      >
        <View style={{ paddingHorizontal: 22, gap: 4 }}>
          <Text
            accessibilityRole="header"
            style={{ color: colors.fg, fontFamily: fonts.display, fontSize: 22 }}
          >
            Where are you up to?
          </Text>
          <Text style={{ color: colors.muted, fontSize: 14 }}>
            {showName
              ? `Pick the last episode of ${showName} you watched.`
              : "Pick the last episode you watched."}
          </Text>
        </View>

        {seasons.length > 1 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ paddingHorizontal: 22, gap: 8 }}
          >
            {seasons.map((s) => (
              <Chip
                key={s.season}
                label={`Season ${s.season}`}
                selected={s.season === season}
                onPress={() => chooseSeason(s)}
              />
            ))}
          </ScrollView>
        )}

        {current && (
          <ScrollView
            ref={grid}
            style={{ maxHeight: 176 }}
            contentContainerStyle={{
              paddingHorizontal: 22,
              flexDirection: "row",
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            {current.episodes.map((e) => (
              <Chip
                key={e.id}
                label={`Ep ${e.number}`}
                spoken={`Season ${current.season}, episode ${e.number}`}
                selected={e.id === episodeId}
                onPress={() => {
                  void Haptics.selectionAsync();
                  setEpisodeId(e.id);
                }}
              />
            ))}
          </ScrollView>
        )}

        <View style={{ paddingHorizontal: 22, gap: 10 }}>
          <Bouncy
            onPress={upTo}
            disabled={!picked}
            scaleTo={0.97}
            accessibilityRole="button"
            accessibilityLabel={
              picked && current
                ? `Watched up to season ${current.season}, episode ${picked.number}`
                : undefined
            }
            style={{
              alignItems: "center",
              paddingVertical: 15,
              borderRadius: radius.sm,
              backgroundColor: colors.accent,
              opacity: picked ? 1 : 0.5,
            }}
          >
            <Text style={{ color: colors.ink, fontWeight: "800", fontSize: 15 }}>
              {picked && current
                ? `Watched up to ${epCode(current.season, picked.number)}`
                : "Watched up to"}
            </Text>
          </Bouncy>
          <View style={{ flexDirection: "row", gap: 10 }}>
            <SecondaryButton label="All caught up" onPress={allCaughtUp} />
            <SecondaryButton
              label="From the beginning"
              onPress={() => onClose(false)}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

function Chip({
  label,
  spoken,
  selected,
  onPress,
}: {
  label: string;
  spoken?: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={spoken ?? label}
      accessibilityState={{ selected }}
      style={{
        paddingHorizontal: 14,
        paddingVertical: 9,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: selected ? colors.accent : colors.line,
        backgroundColor: selected ? "rgba(251,215,55,0.14)" : colors.raised,
      }}
    >
      <Text
        style={{
          color: selected ? colors.accent : colors.fg,
          fontWeight: "700",
          fontSize: 14,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function SecondaryButton({
  label,
  onPress,
}: {
  label: string;
  onPress: () => void;
}) {
  return (
    <Bouncy
      onPress={onPress}
      scaleTo={0.97}
      accessibilityRole="button"
      style={{
        flex: 1,
        alignItems: "center",
        paddingVertical: 13,
        borderRadius: radius.sm,
        borderWidth: 1,
        borderColor: colors.line,
      }}
    >
      <Text style={{ color: colors.muted, fontWeight: "700", fontSize: 14 }}>
        {label}
      </Text>
    </Bouncy>
  );
}
