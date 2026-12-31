import {
  Anchor,
  Badge,
  Button,
  Card,
  Group,
  NativeSelect,
  Pagination,
  Paper,
  SegmentedControl,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  UnstyledButton,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { useMemo } from "react";
import type { TorrentDto } from "./api/torrents";
import styles from "./Portal.module.css";
import { Icon } from "./Icon";
import { Timestamp, useMinute } from "./Timestamp";
import { CopyHash, TorrentActions } from "./TorrentActions";
import { detailUrl, type ListPage } from "./portal-route";
import type { Actions } from "./use-portal";
import { formatFileSize } from "./utils/file-size";
import {
  columns,
  statuses,
  getTorrentResults,
  type Column,
  type ResultOptions,
} from "./utils/torrent-results";

const pageSize = 25;
const sorts = columns.flatMap(({ key, label }) =>
  (["descending", "ascending"] as const).map((direction) => ({
    sort: key,
    direction,
    value: key + direction,
    label: label + (direction === "descending" ? " ↓" : " ↑"),
  })),
);
function Identity({
  row,
  mobile,
  from,
}: {
  row: TorrentDto;
  mobile: boolean;
  from: ListPage;
}) {
  return (
    <Stack gap={0} miw={0}>
      <Group gap="xs" wrap={mobile ? "wrap" : "nowrap"}>
        <Anchor
          className={styles.identifier}
          href={detailUrl(row.hash, from)}
          title={row.name}
          c={row.archived ? "gray.7" : "dark"}
          fw={600}
          size="sm"
          lineClamp={mobile ? undefined : 1}
        >
          {row.name}
        </Anchor>
        {row.archived && (
          <Badge color="gray" variant="light" radius="sm" miw="fit-content">
            Archived
          </Badge>
        )}
      </Group>
      <Group gap={4}>
        <Text ff="monospace" c="gray.7" size="xs">
          {row.hash.slice(0, 8)}…{row.hash.slice(-6)}
        </Text>
        <CopyHash hash={row.hash} />
        {!!row.fallbackCount && (
          <Badge color="orange" variant="light" tt="none">
            {row.fallbackCount}{" "}
            {row.fallbackCount === 1 ? "file needs" : "files need"} review
          </Badge>
        )}
      </Group>
    </Stack>
  );
}

type Props = {
  imdbCode?: string;
  rows: TorrentDto[];
  actions: Actions;
  options: ResultOptions;
  onChange: (next: ResultOptions) => void;
};
export function TorrentList({
  imdbCode,
  rows,
  options,
  onChange,
  actions,
}: Props) {
  const from = imdbCode ? "imdb" : "review";
  const mobile = useMediaQuery("(max-width: 52em)", false, {
    getInitialValueInEffect: false,
  });
  const now = useMinute();
  const matches = useMemo(
    () => getTorrentResults(rows, options),
    [rows, options],
  );
  const pages = Math.ceil(matches.length / pageSize);
  const page = Math.min(options.page, pages || 1);
  const start = (page - 1) * pageSize;
  const visible = matches.slice(start, start + pageSize);
  function change(patch: Partial<ResultOptions>) {
    onChange({ ...options, page: 1, ...patch });
  }
  function sortBy(sort: Column) {
    change({
      sort,
      direction:
        options.sort === sort && options.direction === "descending"
          ? "ascending"
          : "descending",
    });
  }
  return (
    <Paper
      withBorder={!mobile}
      radius="md"
      bg={mobile ? "transparent" : "white"}
    >
      <Stack gap={mobile ? "xs" : "md"}>
        <Stack gap="sm" px={mobile ? 0 : "lg"} pt={mobile ? 0 : "lg"}>
          <Group justify="space-between" gap="xs">
            <Title order={2} fz="h4">
              {!imdbCode
                ? "Needs review"
                : imdbCode === "0"
                  ? "Legacy archives"
                  : `Results for ${imdbCode}`}
            </Title>
            <Badge
              variant="light"
              color="gray"
              size="lg"
              tt="none"
              role="status"
            >
              {matches.length !== rows.length && `${matches.length} of `}
              {rows.length} {rows.length === 1 ? "torrent" : "torrents"}
            </Badge>
          </Group>
          <Group justify="space-between" gap="xs">
            <TextInput
              type="search"
              aria-label="Filter by name"
              placeholder="Filter by name"
              leftSection={<Icon name="filter" />}
              flex={mobile ? "1 0 100%" : 1}
              maw={mobile ? undefined : 420}
              value={options.name}
              onChange={(e) => change({ name: e.currentTarget.value })}
            />
            <SegmentedControl
              size={mobile ? "xs" : "sm"}
              flex={mobile ? 1 : undefined}
              data={[...statuses]}
              value={options.status}
              onChange={(status) => change({ status })}
            />
            {mobile && (
              <NativeSelect
                aria-label="Sort by"
                size="xs"
                value={options.sort + options.direction}
                data={sorts}
                onChange={(e) => {
                  const next = sorts.find(
                    (item) => item.value === e.currentTarget.value,
                  );
                  if (next)
                    change({ sort: next.sort, direction: next.direction });
                }}
              />
            )}
          </Group>
        </Stack>
        {!visible.length ? (
          <Stack align="center" py="xl">
            <Text>
              {rows.length
                ? "No matching torrents."
                : imdbCode
                  ? "No torrents found."
                  : "No files need review."}
            </Text>
            {rows.length > 0 && (
              <Button
                variant="default"
                onClick={() => change({ name: "", status: "All" })}
              >
                Clear filters
              </Button>
            )}
          </Stack>
        ) : mobile ? (
          visible.map((row) => (
            <Card key={row.hash} withBorder radius="md" padding="sm">
              <Group
                justify="space-between"
                align="start"
                wrap="nowrap"
                gap="xs"
              >
                <Identity row={row} mobile from={from} />
                <TorrentActions torrent={row} actions={actions} from={from} />
              </Group>
              <Group gap="xs" mt={4} fz="xs">
                <span>{formatFileSize(row.size)}</span>
                <span>·</span>
                <span>{row.seeders} seeders</span>
                <Text size="xs" c="gray.7">
                  Last cached: <Timestamp date={row.lastCachedAt} now={now} />
                </Text>
              </Group>
            </Card>
          ))
        ) : (
          <Table
            highlightOnHover
            layout="fixed"
            horizontalSpacing="md"
            verticalSpacing="xs"
            aria-label="Torrent results"
          >
            <Table.Thead bg="gray.0">
              <Table.Tr>
                <Table.Th>Name</Table.Th>
                {columns.map(({ key, label }) => {
                  const active = key === options.sort;
                  return (
                    <Table.Th
                      key={key}
                      w={key === "lastCachedAt" ? 158 : 116}
                      aria-sort={active ? options.direction : "none"}
                    >
                      <UnstyledButton
                        c={active ? "teal.9" : undefined}
                        fw={600}
                        fz="sm"
                        onClick={() => sortBy(key)}
                      >
                        <Group gap={4} wrap="nowrap">
                          {label}
                          <Icon
                            name={active ? options.direction : "sort"}
                            size={15}
                          />
                        </Group>
                      </UnstyledButton>
                    </Table.Th>
                  );
                })}
                <Table.Th w={72} aria-label="Actions" />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {visible.map((row) => (
                <Table.Tr key={row.hash}>
                  <Table.Td>
                    <Identity row={row} mobile={false} from={from} />
                  </Table.Td>
                  <Table.Td>{formatFileSize(row.size)}</Table.Td>
                  <Table.Td>{row.seeders}</Table.Td>
                  <Table.Td>
                    <Timestamp date={row.lastCachedAt} now={now} />
                  </Table.Td>
                  <Table.Td>
                    <TorrentActions
                      torrent={row}
                      actions={actions}
                      from={from}
                    />
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
        {pages > 1 && (
          <Group justify="space-between" px={mobile ? 0 : "lg"} pb="md">
            <Text size="sm" c="gray.7">
              {start + 1}-{start + visible.length} of {matches.length}
            </Text>
            <Pagination
              total={pages}
              value={page}
              size={mobile ? "xs" : "sm"}
              siblings={mobile ? 0 : 1}
              onChange={(page) => change({ page })}
            />
          </Group>
        )}
      </Stack>
    </Paper>
  );
}
