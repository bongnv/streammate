import {
  Alert,
  Button,
  Group,
  Modal,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { useForm } from "@mantine/form";
import {
  archiveTorrent,
  restoreTorrent,
  type TorrentDto,
} from "./api/torrents";
import { useSaveTorrent, type SaveProps } from "./use-save-torrent";
import { isImdb } from "./utils/torrent-results";
export function ArchiveDialog({
  torrent,
  ...props
}: SaveProps & { torrent: TorrentDto }) {
  const restoring = torrent.archived;
  const legacy = restoring && torrent.imdbCode === "0";
  const verb = restoring ? "Restore" : "Archive";
  const form = useForm({
    initialValues: { imdbCode: "" },
    validate: {
      imdbCode: (value) =>
        !legacy || (isImdb(value.trim()) && value.trim() !== "0")
          ? null
          : "Enter an IMDb code such as tt1234567",
    },
  });
  const { saving, error, save } = useSaveTorrent(props);
  return (
    <Modal
      opened
      title={`${verb} torrent`}
      onClose={saving ? () => {} : props.onClose}
    >
      <form
        onSubmit={form.onSubmit(({ imdbCode }) =>
          restoring
            ? save(
                () =>
                  restoreTorrent(
                    torrent.hash,
                    legacy ? imdbCode.trim() : undefined,
                  ),
                "Torrent restored",
              )
            : save(() => archiveTorrent(torrent.hash), "Torrent archived"),
        )}
      >
        <Stack>
          <Text fw={600} lineClamp={3}>
            {torrent.name}
          </Text>
          <Text size="sm">
            {restoring
              ? "This torrent will be eligible for addon results again."
              : "This torrent will stay in the portal but will no longer appear in addon results."}
          </Text>
          {legacy && (
            <TextInput
              label="IMDb code"
              description="The original IMDb code was not saved."
              placeholder="tt1234567"
              withAsterisk
              {...form.getInputProps("imdbCode")}
            />
          )}
          {error && <Alert color="red">{error}</Alert>}
          <Group justify="end">
            <Button variant="default" onClick={props.onClose} disabled={saving}>
              Cancel
            </Button>
            <Button
              type="submit"
              color={restoring ? "teal" : "red"}
              loading={saving}
            >
              {verb}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
