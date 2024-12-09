const path = require("path");
const externalModules = [
    "@aws-sdk/credential-providers",
    "@mongodb-js/zstd",
    "gcp-metadata",
    "kerberos",
    "mongodb-client-encryption",
    "snappy",
    "socks",
    "aws4",
].reduce((acc, val) => {
    acc[val] = val;
    return acc;
}, {});

module.exports = {
    entry: "./src/index.ts",
    module: {
        rules: [
            {
                test: /\.tsx?$/,
                use: "ts-loader",
                exclude: /node_modules/,
            },
        ],
    },
    resolve: {
        extensions: [".tsx", ".ts", ".js"],
    },
    output: {
        filename: "app.bundle.js",
        path: path.resolve(__dirname, "dist"),
    },
    target: "node20",
    externalsType: "commonjs",
    externals: externalModules,
};
