import { useState } from "react";
import { notifications } from "@mantine/notifications";
import type { TorrentDto } from "./api/torrents";
export type SaveProps = {
  onSaved: (torrent: TorrentDto) => void;
  onClose: () => void;
  onError: (error: unknown) => string;
};
export function useSaveTorrent({
  onSaved,
  onError,
}: Pick<SaveProps, "onSaved" | "onError">) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function save<T extends TorrentDto>(
    action: () => Promise<T>,
    message: string | ((result: T) => string),
  ) {
    setSaving(true);
    setError("");
    try {
      const result = await action();
      onSaved(result);
      notifications.show({
        message: typeof message === "string" ? message : message(result),
        color: "teal",
      });
    } catch (e) {
      setError(onError(e));
    } finally {
      setSaving(false);
    }
  }
  return { saving, error, save, clearError: () => setError("") };
}
