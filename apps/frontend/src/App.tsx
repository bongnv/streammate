import {
  Alert,
  AppShell,
  Badge,
  Button,
  Container,
  Fieldset,
  Grid,
  Group,
  Modal,
  NumberInput,
  Pagination,
  PasswordInput,
  SimpleGrid,
  Stack,
  Table,
  Tabs,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { useForm, type UseFormReturnType } from "@mantine/form";
import { useDisclosure } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import { useEffect, useState } from "react";
import { ApiAuthenticationError, ApiError } from "./api/errors";
import {
  archiveTorrent,
  cacheTorrent,
  CacheTorrentResult,
  createTorrent,
  getTorrentByHash,
  listTorrentsByImdbCode,
  TorrentDto,
  updateTorrent,
} from "./api/torrents";
import { clearSecretKey, getSecretKey, setSecretKey } from "./auth/session-key";
import { formatFileSize, parseFileSize } from "./utils/file-size";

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
const TORRENT_TABLE_PAGE_SIZE = 25;

export function App() {
  const [hasSecretKey, setHasSecretKey] = useState(
    () => getSecretKey() !== null,
  );
  const [activeTab, setActiveTab] = useState<string | null>("search");
  const [imdbResults, setImdbResults] = useState<TorrentDto[] | null>(null);
  const [hashResult, setHashResult] = useState<TorrentDto | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [searchLoading, setSearchLoading] = useState<string | null>(null);
  const [createLoading, setCreateLoading] = useState(false);
  const [editLoading, setEditLoading] = useState(false);
  const [archiveLoading, setArchiveLoading] = useState<string | null>(null);
  const [cacheLoading, setCacheLoading] = useState<string | null>(null);
  const [selectedTorrent, setSelectedTorrent] = useState<TorrentDto | null>(
    null,
  );
  const [archiveCandidate, setArchiveCandidate] = useState<TorrentDto | null>(
    null,
  );
  const [editOpened, editModal] = useDisclosure(false);
  const [archiveOpened, archiveModal] = useDisclosure(false);

  const secretKeyForm = useForm({
    initialValues: { secretKey: "" },
    validate: {
      secretKey: (value) => (value.trim() ? null : "Secret key is required"),
    },
  });

  const imdbSearchForm = useForm({
    initialValues: { imdbCode: "" },
    validate: {
      imdbCode: validateImdbCode,
    },
  });

  const hashSearchForm = useForm({
    initialValues: { hash: "" },
    validate: {
      hash: validateHash,
    },
  });

  const createForm = useForm<TorrentFormValues>({
    initialValues: emptyTorrentFormValues,
    validate: torrentFormValidation,
  });

  const editForm = useForm<TorrentFormValues>({
    initialValues: emptyTorrentFormValues,
    validate: torrentFormValidation,
  });

  function handleSecretKeySubmit(values: { secretKey: string }) {
    setSecretKey(values.secretKey);
    setHasSecretKey(true);
    secretKeyForm.reset();
    notifications.show({
      color: "teal",
      message: "Secret key saved for this session",
    });
  }

  function handleClearSecretKey() {
    clearSecretKey();
    setHasSecretKey(false);
    setImdbResults(null);
    setHashResult(null);
    setSelectedTorrent(null);
    setCacheLoading(null);
    notifications.show({
      color: "gray",
      message: "Secret key cleared",
    });
  }

  async function handleImdbSearch(values: { imdbCode: string }) {
    setSearchLoading("imdb");
    setSearchError(null);
    try {
      const torrents = await listTorrentsByImdbCode(values.imdbCode.trim());
      setImdbResults(torrents);
    } catch (error) {
      handleApiError(error, setSearchError);
    } finally {
      setSearchLoading(null);
    }
  }

  async function handleHashSearch(values: { hash: string }) {
    setSearchLoading("hash");
    setSearchError(null);
    try {
      const torrent = await getTorrentByHash(values.hash.trim());
      setHashResult(torrent);
    } catch (error) {
      setHashResult(null);
      handleApiError(error, setSearchError);
    } finally {
      setSearchLoading(null);
    }
  }

  async function handleHashCacheClick() {
    const validation = hashSearchForm.validate();
    if (validation.hasErrors) {
      return;
    }

    await handleCacheTorrent(hashSearchForm.values.hash);
  }

  async function handleCreate(values: TorrentFormValues) {
    setCreateLoading(true);
    setCreateError(null);
    try {
      const torrent = await createTorrent(toCreateInput(values));
      createForm.reset();
      setActiveTab("search");
      setHashResult(torrent);
      notifications.show({
        color: "teal",
        message: "Torrent created",
      });
    } catch (error) {
      handleApiError(error, setCreateError);
    } finally {
      setCreateLoading(false);
    }
  }

  async function handleEdit(values: TorrentFormValues) {
    if (!selectedTorrent) {
      return;
    }

    setEditLoading(true);
    try {
      const torrent = await updateTorrent(
        selectedTorrent.hash,
        toUpdateInput(values),
      );
      setSelectedTorrent(torrent);
      setImdbResults((current) => updateTorrentCollection(current, torrent));
      setHashResult((current) =>
        current?.hash === torrent.hash ? torrent : current,
      );
      editModal.close();
      notifications.show({
        color: "teal",
        message: "Torrent updated",
      });
    } catch (error) {
      handleApiError(error, (message) =>
        notifications.show({ color: "red", message }),
      );
    } finally {
      setEditLoading(false);
    }
  }

  async function handleCacheTorrent(hash: string) {
    const normalizedHash = normalizeHashValue(hash);
    setCacheLoading(normalizedHash);
    try {
      const result = await cacheTorrent(normalizedHash);
      notifications.show({
        color: "teal",
        message: getCacheSuccessMessage(result),
      });
    } catch (error) {
      handleApiError(error, (message) =>
        notifications.show({ color: "red", message }),
      );
    } finally {
      setCacheLoading(null);
    }
  }

  function handleEditClick(torrent: TorrentDto) {
    setSelectedTorrent(torrent);
    editForm.setValues(toFormValues(torrent));
    editForm.clearErrors();
    editModal.open();
  }

  function handleArchiveClick(torrent: TorrentDto) {
    setArchiveCandidate(torrent);
    archiveModal.open();
  }

  function handleCacheClick(torrent: TorrentDto) {
    void handleCacheTorrent(torrent.hash);
  }

  async function handleArchiveConfirm() {
    if (!archiveCandidate) {
      return;
    }

    setArchiveLoading(archiveCandidate.hash);
    try {
      const torrent = await archiveTorrent(archiveCandidate.hash);
      setImdbResults((current) =>
        removeTorrentFromCollection(current, torrent.hash),
      );
      setHashResult((current) =>
        current?.hash === torrent.hash ? torrent : current,
      );
      setSelectedTorrent((current) =>
        current?.hash === torrent.hash ? torrent : current,
      );
      archiveModal.close();
      setArchiveCandidate(null);
      notifications.show({
        color: "teal",
        message: "Torrent archived",
      });
    } catch (error) {
      handleApiError(error, (message) =>
        notifications.show({ color: "red", message }),
      );
    } finally {
      setArchiveLoading(null);
    }
  }

  function handleApiError(
    error: unknown,
    setMessage: (message: string) => void,
  ) {
    if (error instanceof ApiAuthenticationError) {
      setHasSecretKey(false);
      setMessage(error.message);
      notifications.show({
        color: "red",
        message: "Secret key is invalid or expired",
      });
      return;
    }

    setMessage(error instanceof ApiError ? error.message : "Request failed");
  }

  const headerAction = hasSecretKey ? (
    <Button variant="subtle" size="compact-sm" onClick={handleClearSecretKey}>
      Clear key
    </Button>
  ) : (
    <Badge variant="light">Admin</Badge>
  );

  return (
    <AppShell header={{ height: 64 }} padding="md" mih="100vh">
      <AppShell.Header bg="white">
        <Group h="100%" px="md" justify="space-between">
          <Title order={3}>Streammate</Title>
          {headerAction}
        </Group>
      </AppShell.Header>
      <AppShell.Main bg="gray.0">
        {hasSecretKey ? (
          <Container size="lg">
            <Stack gap="md">
              <Title order={1}>Torrents</Title>
              <Tabs value={activeTab} onChange={setActiveTab}>
                <Tabs.List>
                  <Tabs.Tab value="search">Search</Tabs.Tab>
                  <Tabs.Tab value="create">Create</Tabs.Tab>
                </Tabs.List>

                <Tabs.Panel value="search" pt="md">
                  <Stack gap="md">
                    <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
                      <Fieldset legend="Search by IMDb">
                        <form
                          onSubmit={imdbSearchForm.onSubmit(handleImdbSearch)}
                        >
                          <Grid align="flex-end">
                            <Grid.Col span={{ base: 12, sm: 8 }}>
                              <TextInput
                                label="IMDb code"
                                placeholder="tt0133093"
                                withAsterisk
                                {...imdbSearchForm.getInputProps("imdbCode")}
                              />
                            </Grid.Col>
                            <Grid.Col span={{ base: 12, sm: 4 }}>
                              <Button
                                type="submit"
                                fullWidth
                                loading={searchLoading === "imdb"}
                              >
                                Search
                              </Button>
                            </Grid.Col>
                          </Grid>
                        </form>
                      </Fieldset>

                      <Fieldset legend="Search by hash">
                        <form
                          onSubmit={hashSearchForm.onSubmit(handleHashSearch)}
                        >
                          <Grid align="flex-end">
                            <Grid.Col span={{ base: 12, sm: 6 }}>
                              <TextInput
                                label="Torrent hash"
                                placeholder="40 hex characters"
                                withAsterisk
                                {...hashSearchForm.getInputProps("hash")}
                              />
                            </Grid.Col>
                            <Grid.Col span={{ base: 6, sm: 3 }}>
                              <Button
                                type="submit"
                                fullWidth
                                loading={searchLoading === "hash"}
                              >
                                Search
                              </Button>
                            </Grid.Col>
                            <Grid.Col span={{ base: 6, sm: 3 }}>
                              <Button
                                type="button"
                                fullWidth
                                variant="light"
                                loading={
                                  cacheLoading ===
                                  normalizeHashValue(hashSearchForm.values.hash)
                                }
                                onClick={handleHashCacheClick}
                              >
                                Cache
                              </Button>
                            </Grid.Col>
                          </Grid>
                        </form>
                      </Fieldset>
                    </SimpleGrid>

                    {searchError && (
                      <Alert color="red" title="Search failed">
                        {searchError}
                      </Alert>
                    )}

                    <Stack gap="sm">
                      <Title order={3}>IMDb results</Title>
                      <TorrentTable
                        torrents={imdbResults}
                        emptyMessage="No IMDb search results loaded."
                        onEdit={handleEditClick}
                        onArchive={handleArchiveClick}
                        onCache={handleCacheClick}
                        archiveLoading={archiveLoading}
                        cacheLoading={cacheLoading}
                      />
                    </Stack>

                    <Stack gap="sm">
                      <Title order={3}>Hash result</Title>
                      <TorrentTable
                        torrents={hashResult ? [hashResult] : null}
                        emptyMessage="No hash result loaded."
                        onEdit={handleEditClick}
                        onArchive={handleArchiveClick}
                        onCache={handleCacheClick}
                        archiveLoading={archiveLoading}
                        cacheLoading={cacheLoading}
                      />
                    </Stack>
                  </Stack>
                </Tabs.Panel>

                <Tabs.Panel value="create" pt="md">
                  <Fieldset legend="Create torrent">
                    <form onSubmit={createForm.onSubmit(handleCreate)}>
                      <Stack gap="md">
                        {createError && (
                          <Alert color="red" title="Create failed">
                            {createError}
                          </Alert>
                        )}
                        {renderTorrentForm(createForm, false)}
                        <Group justify="flex-end">
                          <Button type="submit" loading={createLoading}>
                            Create
                          </Button>
                        </Group>
                      </Stack>
                    </form>
                  </Fieldset>
                </Tabs.Panel>
              </Tabs>
            </Stack>
          </Container>
        ) : (
          <Container size="xs">
            <Fieldset legend="Admin access">
              <form onSubmit={secretKeyForm.onSubmit(handleSecretKeySubmit)}>
                <Stack gap="md">
                  <PasswordInput
                    label="Secret key"
                    withAsterisk
                    {...secretKeyForm.getInputProps("secretKey")}
                  />
                  <Button type="submit">Continue</Button>
                </Stack>
              </form>
            </Fieldset>
          </Container>
        )}
      </AppShell.Main>

      <Modal
        opened={editOpened}
        onClose={editModal.close}
        title="Edit torrent"
        size="lg"
      >
        <form onSubmit={editForm.onSubmit(handleEdit)}>
          <Stack gap="md">
            {renderTorrentForm(editForm, true)}
            <Group justify="flex-end">
              <Button
                variant="subtle"
                type="button"
                onClick={editModal.close}
                disabled={editLoading}
              >
                Cancel
              </Button>
              <Button type="submit" loading={editLoading}>
                Save
              </Button>
            </Group>
          </Stack>
        </form>
      </Modal>

      <Modal
        opened={archiveOpened}
        onClose={archiveModal.close}
        title="Archive torrent"
      >
        <Stack gap="md">
          <Text size="sm">{archiveCandidate?.name}</Text>
          <Group justify="flex-end">
            <Button
              variant="subtle"
              type="button"
              onClick={archiveModal.close}
              disabled={archiveLoading !== null}
            >
              Cancel
            </Button>
            <Button
              color="red"
              type="button"
              onClick={handleArchiveConfirm}
              loading={archiveLoading === archiveCandidate?.hash}
            >
              Archive
            </Button>
          </Group>
        </Stack>
      </Modal>
    </AppShell>
  );
}

function renderTorrentForm(
  form: UseFormReturnType<TorrentFormValues>,
  hashReadOnly: boolean,
) {
  return (
    <Grid>
      <Grid.Col span={{ base: 12, sm: 6 }}>
        <TextInput
          label="Hash"
          withAsterisk
          readOnly={hashReadOnly}
          {...form.getInputProps("hash")}
        />
      </Grid.Col>
      <Grid.Col span={{ base: 12, sm: 6 }}>
        <TextInput
          label="IMDb code"
          placeholder="tt0133093"
          withAsterisk
          {...form.getInputProps("imdbCode")}
        />
      </Grid.Col>
      <Grid.Col span={12}>
        <TextInput label="Name" withAsterisk {...form.getInputProps("name")} />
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
  );
}

type TorrentTableProps = {
  torrents: TorrentDto[] | null;
  emptyMessage: string;
  onEdit: (torrent: TorrentDto) => void;
  onArchive: (torrent: TorrentDto) => void;
  onCache: (torrent: TorrentDto) => void;
  archiveLoading: string | null;
  cacheLoading: string | null;
};

function TorrentTable({
  torrents,
  emptyMessage,
  onEdit,
  onArchive,
  onCache,
  archiveLoading,
  cacheLoading,
}: TorrentTableProps) {
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage(1);
  }, [torrents]);

  if (torrents === null) {
    return (
      <Alert color="gray" variant="light">
        {emptyMessage}
      </Alert>
    );
  }

  if (torrents.length === 0) {
    return (
      <Alert color="gray" variant="light">
        No torrents found.
      </Alert>
    );
  }

  const totalPages = Math.ceil(torrents.length / TORRENT_TABLE_PAGE_SIZE);
  const activePage = Math.min(page, totalPages);
  const startIndex = (activePage - 1) * TORRENT_TABLE_PAGE_SIZE;
  const endIndex = Math.min(
    startIndex + TORRENT_TABLE_PAGE_SIZE,
    torrents.length,
  );
  const visibleTorrents = torrents.slice(startIndex, endIndex);

  return (
    <Stack gap="xs">
      <Table.ScrollContainer minWidth={960}>
        <Table striped highlightOnHover withTableBorder>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Name</Table.Th>
              <Table.Th>Size</Table.Th>
              <Table.Th>Seeders</Table.Th>
              <Table.Th>IMDb</Table.Th>
              <Table.Th>Last cached</Table.Th>
              <Table.Th>Updated</Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {visibleTorrents.map((torrent) => (
              <Table.Tr key={torrent.hash}>
                <Table.Td>
                  <Stack gap={2}>
                    <Text fw={500}>{torrent.name}</Text>
                    <Text size="xs" c="dimmed">
                      {torrent.hash}
                    </Text>
                  </Stack>
                </Table.Td>
                <Table.Td>{formatTorrentSize(torrent.size)}</Table.Td>
                <Table.Td>{torrent.seeders}</Table.Td>
                <Table.Td>
                  {torrent.archived ? (
                    <Badge color="gray" variant="light">
                      Archived
                    </Badge>
                  ) : (
                    torrent.imdbCode
                  )}
                </Table.Td>
                <Table.Td>{formatUpdatedAt(torrent.lastCachedAt)}</Table.Td>
                <Table.Td>{formatUpdatedAt(torrent.updatedAt)}</Table.Td>
                <Table.Td>
                  <Group justify="flex-end">
                    <Button
                      size="compact-sm"
                      variant="light"
                      disabled={
                        archiveLoading === torrent.hash ||
                        cacheLoading === torrent.hash
                      }
                      onClick={() => onEdit(torrent)}
                    >
                      Edit
                    </Button>
                    <Button
                      loading={cacheLoading === torrent.hash}
                      size="compact-sm"
                      variant="light"
                      onClick={() => onCache(torrent)}
                    >
                      Cache
                    </Button>
                    <Button
                      color="red"
                      disabled={
                        torrent.archived || cacheLoading === torrent.hash
                      }
                      loading={archiveLoading === torrent.hash}
                      size="compact-sm"
                      variant="light"
                      onClick={() => onArchive(torrent)}
                    >
                      Archive
                    </Button>
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {totalPages > 1 && (
        <Group justify="space-between">
          <Text size="sm" c="dimmed">
            {startIndex + 1}-{endIndex} of {torrents.length}
          </Text>
          <Pagination
            size="sm"
            total={totalPages}
            value={activePage}
            onChange={setPage}
          />
        </Group>
      )}
    </Stack>
  );
}

function torrentFormValidation(values: TorrentFormValues) {
  return {
    hash: validateHash(values.hash),
    name: values.name.trim() ? null : "Name is required",
    size: validateSize(values.size),
    seeders: validateSeeders(values.seeders),
    imdbCode: validateImdbCode(values.imdbCode),
  };
}

function validateHash(value: string) {
  return /^[a-fA-F0-9]{40}$/.test(value.trim())
    ? null
    : "Hash must be 40 hexadecimal characters";
}

function normalizeHashValue(value: string): string {
  return value.trim().toLowerCase();
}

function getCacheSuccessMessage(result: CacheTorrentResult): string {
  if (result.downloadFinished && result.downloadPresent) {
    return result.alreadyAdded
      ? "Torrent is already downloaded in TorBox"
      : "Torrent cached in TorBox";
  }

  return result.alreadyAdded
    ? `Torrent is already in TorBox (${formatDownloadState(result.downloadState)})`
    : "Torrent sent to TorBox";
}

function formatDownloadState(downloadState: string): string {
  return downloadState.trim() || "downloading";
}

function validateImdbCode(value: string) {
  return value.trim() === "0" || /^tt\d+$/.test(value.trim())
    ? null
    : "IMDb code must look like tt1234567 or 0";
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

function toCreateInput(values: TorrentFormValues) {
  return {
    hash: values.hash.trim(),
    name: values.name.trim(),
    size: parseFileSize(values.size),
    seeders: Number(values.seeders),
    imdbCode: values.imdbCode.trim(),
  };
}

function toUpdateInput(values: TorrentFormValues) {
  return {
    hash: values.hash.trim(),
    name: values.name.trim(),
    size: parseFileSize(values.size),
    seeders: Number(values.seeders),
    imdbCode: values.imdbCode.trim(),
  };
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

function updateTorrentCollection(
  torrents: TorrentDto[] | null,
  updatedTorrent: TorrentDto,
): TorrentDto[] | null {
  return (
    torrents?.map((torrent) =>
      torrent.hash === updatedTorrent.hash ? updatedTorrent : torrent,
    ) ?? null
  );
}

function removeTorrentFromCollection(
  torrents: TorrentDto[] | null,
  hash: string,
): TorrentDto[] | null {
  return torrents?.filter((torrent) => torrent.hash !== hash) ?? null;
}

function formatUpdatedAt(updatedAt?: string): string {
  if (!updatedAt) {
    return "";
  }

  const date = new Date(updatedAt);
  if (Number.isNaN(date.getTime())) {
    return "";
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function formatTorrentSize(size: number): string {
  try {
    return formatFileSize(size);
  } catch {
    return "";
  }
}
