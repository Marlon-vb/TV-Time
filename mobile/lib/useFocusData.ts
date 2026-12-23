import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";
import { onDataChanged } from "./app-events";

/**
 * Load synchronous repo data whenever the screen gains focus, so marking an
 * episode watched on one tab is reflected the moment you switch back. While
 * focused it also reloads when the app returns to the foreground (so "Today"
 * and Watch Next are not yesterday's) and when a sync reports new data.
 */
export function useFocusData<T>(loader: () => T): {
  data: T | null;
  reload: () => void;
} {
  const [data, setData] = useState<T | null>(null);
  const focused = useRef(false);

  const reload = useCallback(() => {
    setData(loader());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loader]);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      reload();
      return () => {
        focused.current = false;
      };
    }, [reload])
  );

  useEffect(() => {
    const refreshIfFocused = () => {
      if (focused.current) reload();
    };
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") refreshIfFocused();
    });
    const unsubscribe = onDataChanged(refreshIfFocused);
    return () => {
      appState.remove();
      unsubscribe();
    };
  }, [reload]);

  return { data, reload };
}
