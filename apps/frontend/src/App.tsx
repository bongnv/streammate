import { AppShell, Badge, Container, Group, Title } from "@mantine/core";

export function App() {
    return (
        <AppShell header={{ height: 64 }} padding="md" mih="100vh">
            <AppShell.Header bg="white">
                <Group h="100%" px="md" justify="space-between">
                    <Title order={3}>Streammate</Title>
                    <Badge variant="light">Admin</Badge>
                </Group>
            </AppShell.Header>
            <AppShell.Main bg="gray.0">
                <Container size="lg">
                    <Title order={1}>Torrents</Title>
                </Container>
            </AppShell.Main>
        </AppShell>
    );
}
