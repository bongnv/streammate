import app from "./app";

if (process.env.NODE_ENV !== "development") {
    console.debug = function () {};
}

process.on("unhandledRejection", (reason) => {
    console.error("Unhandled rejection", reason);
});

process.on("uncaughtException", (err, origin) => {
    console.error(`Caught exception: ${err}\nException origin: ${origin}\n`);
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
    console.log(`[server]: Server is running at :${port}`);
});
