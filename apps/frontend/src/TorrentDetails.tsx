import {
  Alert,
  Anchor,
  Badge,
  Button,
  Code,
  Group,
  Loader,
  Paper,
  Stack,
  Text,
  Title,
} from "@mantine/core";

import { Fragment, type ReactNode } from "react";
import type { TorrentDto } from "./api/torrents";
import styles from "./Portal.module.css";
import { TorrentFiles } from "./TorrentFiles";
import type { SaveProps } from "./use-save-torrent";
import { Icon } from "./Icon";
import { CopyHash, TorrentActions } from "./TorrentActions";
import { Timestamp, useMinute } from "./Timestamp";
import { imdbUrl, pageUrls, type ListPage } from "./portal-route";
import type { Actions } from "./use-portal";
import { formatFileSize } from "./utils/file-size";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Group align="start" wrap="nowrap">
      <Text c="gray.7" size="sm" w={{ base: 82, sm: 160 }}>
        {label}
      </Text>
      <Group gap="xs" flex={1} miw={0}>
        {children}
      </Group>
    </Group>
  );
}
export function TorrentDetails({
  hash,
  from,
  detail,
  actions,
  saveProps,
  retry,
}: {
  hash: string;
  from?: ListPage;
  detail?: { row?: TorrentDto; inTorBox?: boolean; error?: string } | null;
  actions: Actions;
  saveProps: SaveProps;
  retry: () => void;
}) {
  const row = detail?.row;
  const now = useMinute();
  return (
    <Stack gap="lg">
      <Anchor
        href={pageUrls[from ?? "hash"]}
        w="fit-content"
        size="sm"
        fw={600}
      >
        <Group gap="xs">
          <Icon name="back" />
          {from ? "Back to results" : "Back to hash search"}
        </Group>
      </Anchor>
      {!detail ? (
        <Loader aria-label="Loading torrent" />
      ) : detail.error ? (
        <Alert color="red">
          <Stack align="start">
            {detail.error}
            <Button variant="default" onClick={retry}>
              Retry
            </Button>
          </Stack>
        </Alert>
      ) : !row ? (
        <Paper withBorder p="lg">
          <Stack>
            <Title order={2}>Torrent not indexed</Title>
            <Code className={styles.identifier}>{hash}</Code>
            <Group>
              <Button
                loading={actions.busy === "cache"}
                disabled={actions.busy !== null}
                onClick={() => actions.runCacheAction(hash, "cache")}
              >
                Cache
              </Button>
              <Button
                variant="default"
                onClick={() => actions.open({ type: "create", hash })}
              >
                Create torrent
              </Button>
            </Group>
          </Stack>
        </Paper>
      ) : (
        <>
          <Group justify="space-between" align="start">
            <Stack gap="xs" flex="1 1 22rem" miw={0}>
              <Badge variant="light" color={row.archived ? "gray" : "teal"}>
                {row.archived ? "Archived" : "Active"}
              </Badge>
              <Title
                order={1}
                fz={{ base: "h3", sm: "h2" }}
                className={styles.identifier}
              >
                {row.name.split(/(?<=\.)/).map((part, index) => (
                  <Fragment key={index}>
                    {part}
                    <wbr />
                  </Fragment>
                ))}
              </Title>
            </Stack>
            <TorrentActions
              torrent={row}
              actions={actions}
              inTorBox={detail?.inTorBox}
            />
          </Group>
          <Paper withBorder p="lg" radius="md">
            <Stack>
              <Title order={2} fz="h3">
                Torrent details
              </Title>
              <Field label="Info hash">
                <Code className={styles.identifier}>{row.hash}</Code>
                <CopyHash hash={row.hash} />
              </Field>
              <Field label="IMDb ID">
                {row.imdbCode === "0" ? (
                  "Unknown"
                ) : (
                  <Anchor href={imdbUrl(row.imdbCode)}>{row.imdbCode}</Anchor>
                )}
              </Field>
              <Field label="File size">{formatFileSize(row.size)}</Field>
              <Field label="Seeders">{String(row.seeders)}</Field>
            </Stack>
          </Paper>
          <TorrentFiles
            key={`${row.hash}:${from ?? "hash"}`}
            torrent={row}
            startInReview={from === "review"}
            {...saveProps}
          />
          <Paper withBorder p="lg" radius="md">
            <Stack>
              <Title order={2} fz="h3">
                Activity
              </Title>
              <Field label="Last cached">
                <Timestamp date={row.lastCachedAt} now={now} full />
              </Field>
              <Field label="Last updated">
                <Timestamp date={row.updatedAt} now={now} full />
              </Field>
            </Stack>
          </Paper>
        </>
      )}
    </Stack>
  );
}
