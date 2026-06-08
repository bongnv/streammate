import app from "./app";
import { serve } from "@hono/node-server";

if (process.env.NODE_ENV !== "development") {
    console.debug = function () {};
}

process.on("unhandledRejection", (reason) => {
    console.error("Unhandled rejection", reason);
});

process.on("uncaughtException", (err, origin) => {
    console.error(`Caught exception: ${err}\nException origin: ${origin}\n`);
});

const port = process.env.PORT ? parseInt(process.env.PORT) : 3000;

serve(
    {
        ...app,
        port,
    },
    (info) => {
        console.log(`[server]: Server is running at ${info.port}`);
    },
);
