import {
  ActionIcon,
  AppShell,
  Badge,
  Button,
  Container,
  Fieldset,
  Group,
  Menu,
  PasswordInput,
  Stack,
  ThemeIcon,
  Title,
} from "@mantine/core";
import { useForm } from "@mantine/form";
import { notifications } from "@mantine/notifications";
import { useCallback, useSyncExternalStore } from "react";
import versionFile from "../../backend/VERSION?raw";
import { ApiAuthenticationError, ApiError } from "./api/errors";
import {
  clearSecretKey,
  getSecretKey,
  setSecretKey,
  subscribeToSecretKey,
} from "./auth/secret-key";
import { Icon } from "./Icon";
import { Portal } from "./Portal";

const portalVersion = versionFile.trim();

function PortalVersion() {
  return (
    <Menu trigger="click-hover" withArrow shadow="sm" closeDelay={150}>
      <Menu.Target>
        <ActionIcon variant="subtle" color="gray.6" aria-label="Portal version">
          <Icon name="info" />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>Portal version {portalVersion}</Menu.Label>
        <Menu.Item
          component="a"
          href={`https://github.com/bongnv/streammate/blob/v${portalVersion}/CHANGELOG.md`}
          target="_blank"
          rel="noopener noreferrer"
        >
          View changelog
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

export function App() {
  const authorized = useSyncExternalStore(subscribeToSecretKey, () =>
    Boolean(getSecretKey()),
  );
  const login = useForm({
    initialValues: { secretKey: "" },
    validate: {
      secretKey: (value) => (value.trim() ? null : "Secret key is required"),
    },
  });
  const handleError = useCallback((error: unknown) => {
    if (error instanceof ApiAuthenticationError) {
      notifications.show({
        color: "red",
        message: "Secret key is invalid or expired",
      });
    }
    return error instanceof ApiError ? error.message : "Request failed";
  }, []);
  return (
    <AppShell header={{ height: 64 }} padding="md" bg="gray.0" mih="100vh">
      <AppShell.Header>
        <Group
          h="100%"
          justify="space-between"
          wrap="nowrap"
          gap={4}
          px={{ base: "sm", sm: "lg" }}
        >
          <Group gap="xs" wrap="nowrap">
            <ThemeIcon size="lg" radius="md" color="teal.8">
              <Icon name="brand" size={23} />
            </ThemeIcon>
            <Group gap={2} wrap="nowrap">
              <Title order={3}>Streammate</Title>
              <PortalVersion />
            </Group>
          </Group>
          {authorized ? (
            <Button
              variant="subtle"
              px="xs"
              onClick={() => {
                clearSecretKey();
                notifications.show({ message: "Secret key cleared" });
              }}
            >
              Clear key
            </Button>
          ) : (
            <Badge variant="light">Admin</Badge>
          )}
        </Group>
      </AppShell.Header>
      <AppShell.Main>
        <Container size={authorized ? "lg" : "xs"} px={0} py="sm">
          {authorized ? (
            <Portal onError={handleError} />
          ) : (
            <Fieldset legend="Admin access">
              <form
                onSubmit={login.onSubmit(({ secretKey }) => {
                  try {
                    setSecretKey(secretKey);
                    login.reset();
                  } catch {
                    login.setFieldError(
                      "secretKey",
                      "Allow browser storage to save your key.",
                    );
                  }
                })}
              >
                <Stack>
                  <PasswordInput
                    label="Secret key"
                    description="This browser remembers your key until you clear it. Use a trusted device."
                    withAsterisk
                    {...login.getInputProps("secretKey")}
                  />
                  <Button type="submit">Continue</Button>
                </Stack>
              </form>
            </Fieldset>
          )}
        </Container>
      </AppShell.Main>
    </AppShell>
  );
}
