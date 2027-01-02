import {
  Alert,
  Badge,
  Button,
  Group,
  Loader,
  Modal,
  Paper,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import type { ImdbLookup } from "./api/torrents";
import { ArchiveDialog } from "./ArchiveDialog";
import { Icon } from "./Icon";
import { pageUrls } from "./portal-route";
import { Timestamp, useMinute } from "./Timestamp";
import { TorrentDetails } from "./TorrentDetails";
import { TorrentEditor } from "./TorrentEditor";
import { TorrentList } from "./TorrentList";
import { usePortal } from "./use-portal";

const pages = [
  { id: "imdb", label: "IMDb" },
  { id: "hash", label: "Hash" },
  { id: "review", label: "Review" },
] as const;

function TorrentSearch({
  label,
  query,
  setQuery,
  search,
  error,
  loading,
}: {
  label: string;
  query: string;
  setQuery: (value: string) => void;
  search: () => void;
  error: string;
  loading?: boolean;
}) {
  return (
    <form
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        search();
      }}
    >
      <Group align="start" gap="xs">
        <TextInput
          flex="1 0 165px"
          miw={0}
          type="search"
          size="md"
          aria-label={label}
          placeholder={label}
          leftSection={<Icon name="search" />}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          disabled={loading}
          error={error || undefined}
        />
        <Button size="md" type="submit" loading={loading}>
          Search
        </Button>
      </Group>
    </form>
  );
}

function ImdbSummary({ details, lastIndexedAt }: ImdbLookup) {
  const now = useMinute();
  if (!details && !lastIndexedAt) return null;
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="xs">
        {details && (
          <>
            <Group gap="xs">
              {details.title && (
                <Title order={2} fz="h4">
                  {details.title}
                </Title>
              )}
              <Badge variant="light">
                {details.kind === "movie" ? "Movie" : "Series"}
              </Badge>
            </Group>
            {(details.year || details.runtimeMinutes) && (
              <Group gap="md">
                {details.year && <Text size="sm">Year: {details.year}</Text>}
                {details.runtimeMinutes && (
                  <Text size="sm">
                    {details.kind === "series" ? "Episode runtime" : "Runtime"}:{" "}
                    {details.runtimeMinutes} min
                  </Text>
                )}
              </Group>
            )}
          </>
        )}
        {lastIndexedAt && (
          <Text size="sm">
            Last indexed: <Timestamp date={lastIndexedAt} now={now} full />
          </Text>
        )}
      </Stack>
    </Paper>
  );
}

export function Portal({ onError }: { onError: (error: unknown) => string }) {
  const { page, imdb, torrent, review, dialog, actions, saveProps, onEdited } =
    usePortal(onError);
  return (
    <Stack gap="lg">
      <Group component="nav" aria-label="Portal" gap="xs">
        {pages.map(({ id, label }) => (
          <Button
            key={id}
            component="a"
            href={pageUrls[id]}
            aria-current={page === id ? "page" : undefined}
            variant={page === id ? "light" : "subtle"}
          >
            {label}
          </Button>
        ))}
      </Group>
      {torrent.hash ? (
        <TorrentDetails
          hash={torrent.hash}
          from={torrent.from}
          detail={torrent.detail}
          retry={torrent.retry}
          saveProps={saveProps}
          actions={actions}
        />
      ) : (
        <>
          <Group justify="space-between">
            <Title order={1} fz="h2">
              {page === "imdb"
                ? "IMDb lookup"
                : page === "hash"
                  ? "Hash lookup"
                  : "Review"}
            </Title>
            <Button
              variant="default"
              leftSection={<Icon name="plus" />}
              onClick={() => actions.open({ type: "create" })}
              disabled={page === "imdb" && imdb.loading}
            >
              Create torrent
            </Button>
          </Group>
          {page === "imdb" && (
            <>
              <TorrentSearch label="IMDb code" {...imdb} />
              {imdb.result && (
                <>
                  <ImdbSummary {...imdb.result} />
                  <TorrentList
                    imdbCode={imdb.result.imdbCode}
                    rows={imdb.result.torrents}
                    options={imdb.options}
                    onChange={imdb.setOptions}
                    actions={actions}
                  />
                </>
              )}
            </>
          )}
          {page === "hash" && (
            <TorrentSearch label="Torrent hash" {...torrent} />
          )}
          {page === "review" && (
            <>
              {review.loading ? (
                <Loader aria-label="Loading review queue" />
              ) : review.error !== undefined ? (
                <Alert color="red">
                  <Stack align="start">
                    {review.error}
                    <Button variant="default" onClick={review.reload}>
                      Retry
                    </Button>
                  </Stack>
                </Alert>
              ) : (
                review.rows && (
                  <>
                    <Button
                      variant="default"
                      w="fit-content"
                      onClick={review.reload}
                    >
                      Refresh review queue
                    </Button>
                    <TorrentList
                      rows={review.rows}
                      options={review.options}
                      onChange={review.setOptions}
                      actions={actions}
                    />
                  </>
                )
              )}
            </>
          )}
        </>
      )}
      {dialog?.type === "remove" && (
        <Modal
          opened
          title="Remove from TorBox?"
          onClose={() => {
            if (actions.busy !== "remove") actions.open(null);
          }}
        >
          <Stack>
            <Text fw={600} lineClamp={3}>
              {dialog.torrent.name}
            </Text>
            <Text size="sm">
              This removes the torrent from your TorBox account and stops any
              download in progress. Streammate keeps the torrent and its file
              assignments. It may still be available through the shared cache.
            </Text>
            <Group justify="end">
              <Button
                variant="default"
                disabled={actions.busy === "remove"}
                onClick={() => actions.open(null)}
              >
                Cancel
              </Button>
              <Button
                color="red"
                loading={actions.busy === "remove"}
                onClick={() =>
                  actions.runCacheAction(dialog.torrent.hash, "remove")
                }
              >
                Remove from TorBox
              </Button>
            </Group>
          </Stack>
        </Modal>
      )}
      {dialog?.type === "archive" && (
        <ArchiveDialog {...saveProps} torrent={dialog.torrent} />
      )}
      {dialog?.type === "edit" && (
        <TorrentEditor
          {...saveProps}
          onSaved={onEdited}
          torrent={dialog.torrent}
        />
      )}
      {dialog?.type === "create" && (
        <TorrentEditor
          {...saveProps}
          hash={dialog.hash}
          imdbCode={page === "imdb" ? imdb.result?.imdbCode : undefined}
        />
      )}
    </Stack>
  );
}
