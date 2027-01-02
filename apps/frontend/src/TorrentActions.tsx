import {
  ActionIcon,
  Button,
  CopyButton,
  Group,
  Menu,
  Tooltip,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import type { TorrentDto } from "./api/torrents";
import { Icon } from "./Icon";
import { detailUrl, type ListPage } from "./portal-route";
import type { Actions } from "./use-portal";

export function CopyHash({ hash }: { hash: string }) {
  return (
    <CopyButton value={hash}>
      {({ copied, copy }) => (
        <Tooltip label={copied ? "Copied" : "Copy hash"}>
          <ActionIcon
            variant="subtle"
            color={copied ? "teal" : "gray"}
            aria-label={copied ? "Copied" : "Copy hash"}
            onClick={copy}
          >
            <Icon name={copied ? "check" : "copy"} size={15} />
          </ActionIcon>
        </Tooltip>
      )}
    </CopyButton>
  );
}

export function TorrentActions({
  torrent,
  actions,
  from,
  inTorBox,
}: {
  torrent: TorrentDto;
  actions: Actions;
  from?: ListPage;
  inTorBox?: boolean;
}) {
  const { hash, archived } = torrent;
  const archive = () => actions.open({ type: "archive", torrent });
  const edit = () => actions.open({ type: "edit", torrent });
  const cache = () => actions.runCacheAction(hash, "cache");
  const reset = () => actions.runCacheAction(hash, "reset");
  const label = archived ? "Restore" : "Archive";
  const statusIcon = <Icon name={archived ? "restore" : "archive"} />;
  if (!from)
    return (
      <Group gap="xs">
        {inTorBox === false && (
          <Button
            leftSection={<Icon name="cache" />}
            loading={actions.busy === "cache"}
            disabled={actions.busy !== null}
            onClick={cache}
          >
            Cache
          </Button>
        )}
        {inTorBox === true && (
          <Button
            variant="default"
            disabled={actions.busy !== null}
            onClick={() => actions.open({ type: "remove", torrent })}
          >
            Remove from TorBox
          </Button>
        )}
        <Button
          variant="default"
          leftSection={<Icon name="cooldown" />}
          loading={actions.busy === "reset"}
          disabled={actions.busy !== null}
          onClick={reset}
        >
          Reset cooldown
        </Button>
        <Button
          variant="default"
          onClick={edit}
          leftSection={<Icon name="edit" />}
        >
          Edit
        </Button>
        <Button
          variant="light"
          color={archived ? "teal" : "red"}
          leftSection={statusIcon}
          onClick={archive}
        >
          {label}
        </Button>
      </Group>
    );
  return (
    <Menu width={190} position="bottom-end" shadow="md" radius="md">
      <Menu.Target>
        <ActionIcon
          size="lg"
          variant="default"
          aria-label={`Actions for ${torrent.name}`}
        >
          <Icon name="more" size={20} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item
          component="a"
          href={detailUrl(hash, from)}
          leftSection={<Icon name="view" />}
        >
          View details
        </Menu.Item>
        <Menu.Item
          leftSection={<Icon name="copy" />}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(hash);
              notifications.show({ message: "Hash copied" });
            } catch {
              notifications.show({
                color: "red",
                message: "Could not copy hash",
              });
            }
          }}
        >
          Copy hash
        </Menu.Item>
        <Menu.Item
          disabled={actions.busy !== null}
          onClick={reset}
          leftSection={<Icon name="cooldown" />}
        >
          Reset cooldown
        </Menu.Item>
        <Menu.Item onClick={edit} leftSection={<Icon name="edit" />}>
          Edit
        </Menu.Item>
        <Menu.Divider />
        <Menu.Item
          color={archived ? "teal" : "red"}
          onClick={archive}
          leftSection={statusIcon}
        >
          {label}
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
