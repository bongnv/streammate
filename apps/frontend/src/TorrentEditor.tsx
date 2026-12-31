import {
  Alert,
  Button,
  Grid,
  Group,
  Modal,
  NumberInput,
  Stack,
  TextInput,
} from "@mantine/core";
import { useForm } from "@mantine/form";
import { createTorrent, updateTorrent, type TorrentDto } from "./api/torrents";
import { formatFileSize, parseFileSize } from "./utils/file-size";
import { useSaveTorrent, type SaveProps } from "./use-save-torrent";
import { isHash, isImdb } from "./utils/torrent-results";
type TorrentFormValues = {
  hash: string;
  name: string;
  size: string;
  seeders: number | string;
  imdbCode: string;
};

const emptyTorrentFormValues: TorrentFormValues = {
  hash: "",
  name: "",
  size: "",
  seeders: 0,
  imdbCode: "",
};
function torrentFormValidation(values: TorrentFormValues) {
  return {
    hash: isHash(values.hash.trim())
      ? null
      : "Hash must be 40 hexadecimal characters",
    name: values.name.trim() ? null : "Name is required",
    size: validateSize(values.size),
    seeders: validateSeeders(values.seeders),
    imdbCode: isImdb(values.imdbCode.trim())
      ? null
      : "IMDb code must look like tt1234567 or 0",
  };
}

function validateSize(value: string) {
  try {
    parseFileSize(value);
    return null;
  } catch {
    return "Size must look like 1.4GB";
  }
}

function validateSeeders(value: number | string) {
  if (value === "") {
    return "Seeders must be a non-negative integer";
  }

  const seeders = Number(value);
  return Number.isInteger(seeders) && seeders >= 0
    ? null
    : "Seeders must be a non-negative integer";
}

function toFormValues(torrent: TorrentDto): TorrentFormValues {
  return {
    hash: torrent.hash,
    name: torrent.name,
    size: formatFileSize(torrent.size),
    seeders: torrent.seeders,
    imdbCode: torrent.imdbCode,
  };
}

export function TorrentEditor({
  torrent,
  hash,
  imdbCode,
  ...props
}: SaveProps & { torrent?: TorrentDto; hash?: string; imdbCode?: string }) {
  const initialValues = torrent
    ? toFormValues(torrent)
    : { ...emptyTorrentFormValues, hash: hash ?? "", imdbCode: imdbCode ?? "" };
  const form = useForm<TorrentFormValues>({
    initialValues,
    validate: torrentFormValidation,
  });
  const { save, error, saving } = useSaveTorrent(props);
  function submit(values: TorrentFormValues) {
    const input = {
      hash: values.hash.trim().toLowerCase(),
      imdbCode: values.imdbCode.trim(),
      name: values.name.trim(),
      seeders: Number(values.seeders),
      // The display size is rounded; submitting it unchanged must not alter the stored bytes.
      size:
        torrent && values.size.trim() === initialValues.size
          ? torrent.size
          : parseFileSize(values.size),
    };
    return torrent
      ? save(() => updateTorrent(torrent.hash, input), "Torrent updated")
      : save(() => createTorrent(input), "Torrent created");
  }
  return (
    <Modal
      opened
      onClose={saving ? () => {} : props.onClose}
      title={torrent ? "Edit torrent" : "Create torrent"}
      size="lg"
    >
      <form onSubmit={form.onSubmit(submit)}>
        <Stack>
          {error && <Alert color="red">{error}</Alert>}
          <Grid>
            <Grid.Col span={{ base: 12, sm: 6 }}>
              <TextInput
                label="Hash"
                withAsterisk
                readOnly={Boolean(torrent || hash)}
                {...form.getInputProps("hash")}
              />
            </Grid.Col>
            <Grid.Col span={{ base: 12, sm: 6 }}>
              <TextInput
                label="IMDb code"
                placeholder="tt0133093"
                readOnly={torrent?.imdbCode === "0"}
                description={
                  torrent?.imdbCode === "0"
                    ? "Set the IMDb code when restoring this torrent."
                    : undefined
                }
                withAsterisk
                {...form.getInputProps("imdbCode")}
              />
            </Grid.Col>
            <Grid.Col span={12}>
              <TextInput
                label="Name"
                withAsterisk
                {...form.getInputProps("name")}
              />
            </Grid.Col>
            <Grid.Col span={{ base: 12, sm: 6 }}>
              <TextInput
                label="Size"
                placeholder="1.4GB"
                withAsterisk
                {...form.getInputProps("size")}
              />
            </Grid.Col>
            <Grid.Col span={{ base: 12, sm: 6 }}>
              <NumberInput
                label="Seeders"
                min={0}
                step={1}
                allowDecimal={false}
                allowNegative={false}
                withAsterisk
                {...form.getInputProps("seeders")}
              />
            </Grid.Col>
          </Grid>
          <Group justify="end">
            <Button variant="default" onClick={props.onClose} disabled={saving}>
              Cancel
            </Button>
            <Button loading={saving} type="submit">
              {torrent ? "Save" : "Create"}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
