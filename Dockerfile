# Read-only Solana MCP server over stdio. No dependencies to install.
#   docker build -t solana-readonly-mcp .
#   docker run -i --rm -e SOLANA_RPC_URL=https://your-rpc solana-readonly-mcp
FROM node:22-alpine
WORKDIR /app
COPY package.json LICENSE ./
COPY bin ./bin
COPY src ./src
USER node
ENTRYPOINT ["node", "bin/cli.js"]
