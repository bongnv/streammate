import {
  Alert,
  Anchor,
  Badge,
  Button,
  Divider,
  Group,
  Loader,
  Modal,
  Paper,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { useEffect, useState } from "react";
import {
  getFiles,
  reprocessFiles,
  updateFiles,
  type FileEdit,
  type TorrentDto,
  type TorrentFile,
} from "./api/torrents";
import { type SaveProps, useSaveTorrent } from "./use-save-torrent";
import { formatFileSize } from "./utils/file-size";
import { isImdb } from "./utils/torrent-results";
import styles from "./Portal.module.css";

function assignment(file: TorrentFile) {
  if (file.unsupported) return "Multiple episodes · unsupported";
  if (file.lookupPending) return "Matching movie";
  if (!file.imdbCode) return "Unassigned";
  return file.season === null
    ? file.imdbCode
    : `${file.imdbCode} · S${file.season} E${file.episode}`;
}

export function TorrentFiles({
  torrent,
  startInReview,
  onSaved,
  onError,
}: SaveProps & { torrent: TorrentDto; startInReview: boolean }) {
  const [files, setFiles] = useState<TorrentFile[]>();
  const [reviewOnly, setReviewOnly] = useState(startInReview);
  const [editing, setEditing] = useState<TorrentFile>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const {
    save,
    saving,
    error: saveError,
    clearError,
  } = useSaveTorrent({ onSaved, onError });
  useEffect(() => {
    let cancelled = false;
    getFiles(torrent.hash)
      .then(({ files }) => {
        if (!cancelled) setFiles(files);
      })
      .catch((e) => {
        if (!cancelled) setError(onError(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [torrent.hash, onError, revision]);
  function refresh() {
    clearError();
    setLoading(true);
    setError("");
    setRevision((v) => v + 1);
  }
  function submit(input: FileEdit) {
    void save(
      async () => {
        const result = await updateFiles(torrent.hash, input);
        setFiles(result.files);
        setEditing(undefined);
        return result.torrent;
      },
      "retryMatching" in input
        ? "TMDB matching queued"
        : "File assignments saved",
    );
  }
  function reprocess() {
    void save(
      async () => {
        const {
          files,
          torrent: saved,
          report,
        } = await reprocessFiles(torrent.hash);
        setFiles(files);
        setEditing(undefined);
        return { ...saved, report };
      },
      ({ report }) =>
        `${report.assigned} assigned, ${report.queued} queued, ${report.needsReview} still in Review.`,
    );
  }
  const reviewFiles = files?.filter((file) => file.fallback) ?? [];
  const canReprocess =
    !loading &&
    !error &&
    !torrent.archived &&
    torrent.imdbCode !== "0" &&
    reviewFiles.some((file) => !file.imdbCode);
  const retryIds =
    files?.filter((file) => file.canRetry).map((file) => file.id) ?? [];
  const canRetry =
    !loading && !error && !torrent.archived && retryIds.length > 0;
  return (
    <Paper withBorder p="lg" radius="md">
      <Stack>
        <Group justify="space-between">
          <Title order={2} fz="h3">
            Files
          </Title>
          <Group gap={6}>
            {canReprocess && (
              <Button
                size="xs"
                px={8}
                variant="light"
                disabled={saving}
                onClick={reprocess}
              >
                Reprocess files
              </Button>
            )}
            {canRetry && (
              <Button
                size="xs"
                px={8}
                variant="light"
                disabled={saving}
                onClick={() => submit({ ids: retryIds, retryMatching: true })}
              >
                Retry TMDB matching
              </Button>
            )}
            <Button
              size="xs"
              px={8}
              variant="default"
              onClick={refresh}
              disabled={loading || saving}
            >
              Refresh files
            </Button>
          </Group>
        </Group>
        {loading ? (
          <Loader size="sm" aria-label="Loading files" />
        ) : error ? (
          <Alert color="red">{error}</Alert>
        ) : !files?.length ? (
          <Text c="dimmed" size="sm">
            No video files yet. Files appear after a successful TorBox cache
            check.
          </Text>
        ) : (
          <>
            <Group>
              <SegmentedControl
                aria-label="Filter files"
                size="xs"
                value={reviewOnly ? "review" : "all"}
                onChange={(value) => setReviewOnly(value === "review")}
                data={[
                  { value: "all", label: `All files (${files.length})` },
                  {
                    value: "review",
                    label: `Needs review (${reviewFiles.length})`,
                  },
                ]}
              />
            </Group>
            {saveError && !editing && <Alert color="red">{saveError}</Alert>}
            {reviewOnly && reviewFiles.length === 0 && (
              <Text c="dimmed" size="sm">
                No files need review.{" "}
                <Anchor
                  component="button"
                  type="button"
                  onClick={() => setReviewOnly(false)}
                >
                  Show all files
                </Anchor>
              </Text>
            )}
            {(reviewOnly ? reviewFiles : files).map((file) => (
              <Stack key={file.id} gap="sm">
                <Divider />
                <Stack gap={6} miw={0}>
                  <Text size="sm" fw={500} className={styles.identifier}>
                    {file.path}
                  </Text>
                  <Group gap="xs">
                    <Text size="xs" c="dimmed">
                      {formatFileSize(file.size)}
                    </Text>
                    <Badge
                      tt="none"
                      variant="light"
                      color={
                        file.imdbCode
                          ? "teal"
                          : file.lookupPending
                            ? "blue"
                            : "gray"
                      }
                      style={{
                        whiteSpace: "normal",
                        height: "auto",
                        paddingBlock: 3,
                      }}
                    >
                      {assignment(file)}
                    </Badge>
                    {file.fallback && (
                      <Badge color="orange" variant="light" tt="none">
                        Needs review
                      </Badge>
                    )}
                    {!file.unsupported && (
                      <Button
                        size="compact-sm"
                        variant="subtle"
                        aria-label={`Edit ${file.path}`}
                        disabled={saving}
                        onClick={() => {
                          clearError();
                          setEditing(file);
                        }}
                      >
                        Edit file
                      </Button>
                    )}
                  </Group>
                </Stack>
              </Stack>
            ))}
          </>
        )}
        {editing && (
          <FileEditor
            file={editing}
            onClose={() => {
              clearError();
              setEditing(undefined);
            }}
            onSave={submit}
            saving={saving}
            error={saveError}
          />
        )}
      </Stack>
    </Paper>
  );
}

function FileEditor({
  file,
  onSave,
  onClose,
  saving,
  error,
}: {
  file: TorrentFile;
  onSave: (input: FileEdit) => void;
  onClose: () => void;
  saving: boolean;
  error: string;
}) {
  const [code, setCode] = useState(file.imdbCode ?? "");
  const [season, setSeason] = useState(file.season?.toString() ?? "");
  const [episode, setEpisode] = useState(file.episode?.toString() ?? "");
  const [invalid, setInvalid] = useState("");
  const number = (text: string) =>
    /^\d+$/.test(text) && Number.isSafeInteger(Number(text));
  return (
    <Modal
      opened
      title="Edit file"
      onClose={() => {
        if (!saving) onClose();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const id = code.trim();
          if (id && (!isImdb(id) || id === "0")) {
            setInvalid("Enter an IMDb ID such as tt0133093.");
            return;
          }
          if (
            (season || episode) &&
            (!id || !number(season) || !number(episode))
          ) {
            setInvalid(
              "Enter an IMDb ID, one season and one episode, or leave both numbers blank for a movie.",
            );
            return;
          }
          setInvalid("");
          onSave({
            ids: [file.id],
            imdbCode: id || null,
            season: season ? Number(season) : null,
            episode: episode ? Number(episode) : null,
          });
        }}
      >
        <Stack>
          <Text size="sm" className={styles.identifier}>
            {file.path}
          </Text>
          <TextInput
            label="File IMDb ID"
            value={code}
            onChange={(e) => setCode(e.currentTarget.value)}
            placeholder="tt0133093"
          />
          <Group grow wrap="nowrap">
            <TextInput
              label="Season"
              inputMode="numeric"
              value={season}
              onChange={(e) => setSeason(e.currentTarget.value)}
            />
            <TextInput
              label="Episode"
              inputMode="numeric"
              value={episode}
              onChange={(e) => setEpisode(e.currentTarget.value)}
            />
          </Group>
          <Text size="sm" c="gray.7">
            Leave both numbers blank for a movie. Clear all fields to exclude
            this file and stop automatic matching.
          </Text>
          {(invalid || error) && <Alert color="red">{invalid || error}</Alert>}
          <Group justify="end">
            <Button variant="default" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button loading={saving} type="submit">
              Save file
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
