# Build Instructions

Upstream artifacts that define what was built: `code-generation-plan.md` and `code-summary.md` in each unit's `construction/<unit>/code/` directory. Consult those before debugging a build failure to understand intended module boundaries and generated file paths.

## Prerequisites

All build tools must be available in your shell's PATH before running any command. Claude Code and CI both run non-interactive shells; add exports to `~/.zshenv` (zsh) or `~/.bashrc` (bash).

| Tool | Required version | Install |
|------|-----------------|---------|
| Node.js | 20.x LTS | `nvm install 20 && nvm use 20` or via system package manager |
| pnpm | 9.x | `npm install -g pnpm@9` or `corepack enable && corepack prepare pnpm@9 --activate` |
| Docker | 24+ with Compose v2 | Docker Desktop or `apt-get install docker-ce docker-compose-plugin` |
| AWS CLI | v2 | `curl "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o awscliv2.zip && unzip awscliv2.zip && sudo ./aws/install` |
| bun | latest | `curl -fsSL https://bun.sh/install \| bash` (required for AI-DLC hooks) |

Verify your environment:

```bash
node --version      # v20.x.x
pnpm --version      # 9.x.x
docker compose version   # Docker Compose version v2.x.x
aws --version       # aws-cli/2.x.x
```

## Environment Setup

Each package that communicates with external services requires environment variables. Copy example files before the first build:

```bash
# From workspace root
cp /Users/junghwan/Desktop/aws-debut/packages/platform-api/.env.example \
   /Users/junghwan/Desktop/aws-debut/packages/platform-api/.env

cp /Users/junghwan/Desktop/aws-debut/packages/workspace-server/.env.example \
   /Users/junghwan/Desktop/aws-debut/packages/workspace-server/.env

cp /Users/junghwan/Desktop/aws-debut/packages/ai-job-worker/.env.example \
   /Users/junghwan/Desktop/aws-debut/packages/ai-job-worker/.env
```

Minimum required variables for a local build (no external services):

```bash
# platform-api
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/awsdebut
JWT_SECRET=local-dev-secret-min-32-chars-replace-in-prod
AWS_REGION=us-east-1

# workspace-server
REDIS_URL=redis://localhost:6379
JWT_SECRET=local-dev-secret-min-32-chars-replace-in-prod

# ai-job-worker
AWS_REGION=us-east-1
SQS_QUEUE_URL=http://localhost:4566/000000000000/ai-job-queue
OPENAI_API_KEY=sk-placeholder   # Only needed for live AI calls
```

For AWS integration (CDK deploy, SQS, S3): ensure `~/.aws/credentials` or IAM instance profile provides credentials with the least-privilege roles defined in `packages/infra/`. The infra unit's `code-summary.md` lists the exact IAM actions required.

## Dependency Installation

```bash
cd /Users/junghwan/Desktop/aws-debut/packages
pnpm install
```

pnpm reads `pnpm-workspace.yaml` at the packages root and installs all workspaces in a single pass. The `node_modules` at workspace root holds hoisted shared dependencies; per-package `node_modules` hold non-hoistable overrides.

If you encounter a lockfile conflict after rebasing:

```bash
pnpm install --frozen-lockfile   # CI: fail on lockfile drift
# or
pnpm install                     # Dev: regenerate lockfile
```

## Build Commands

### TypeScript typecheck (all packages)

```bash
cd /Users/junghwan/Desktop/aws-debut/packages
pnpm -r run typecheck
```

This runs `tsc --noEmit` in every package that declares a `typecheck` script. Errors here block code-generation output from being type-safe. Fix type errors before proceeding to the compile step.

### Compile all packages

```bash
cd /Users/junghwan/Desktop/aws-debut/packages
pnpm -r run build
```

Build order is determined by pnpm's dependency graph. Packages that produce compiled output (CJS/ESM) before downstream consumers pick it up. Typical order:

1. `data-contracts` — Zod schemas and Drizzle ORM types, consumed by all other packages
2. `content-ingestion` — shared library consumed by platform-api and ai-job-worker
3. `platform-api` — NestJS app, depends on data-contracts and content-ingestion
4. `workspace-server` — WebSocket server, depends on data-contracts
5. `ai-job-worker` — SQS consumer, depends on data-contracts and content-ingestion
6. `features` — React component library, depends on data-contracts
7. `web-shell` — Next.js 15 app, depends on features and data-contracts
8. `infra` — AWS CDK stacks, depends on all service package names but not their runtime code

### Build individual packages

```bash
cd /Users/junghwan/Desktop/aws-debut/packages
pnpm --filter data-contracts run build
pnpm --filter platform-api run build
pnpm --filter web-shell run build
pnpm --filter infra run build
```

### CDK synth (infra package)

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/infra
pnpm run cdk synth
```

Outputs CloudFormation templates to `cdk.out/`. No AWS credentials required for synth. Requires the infra package to be compiled first.

## Build Verification

After a full build, verify output artifacts exist:

```bash
# NestJS compiled output
ls /Users/junghwan/Desktop/aws-debut/packages/platform-api/dist/main.js

# data-contracts compiled types
ls /Users/junghwan/Desktop/aws-debut/packages/data-contracts/dist/index.js

# Next.js production build
ls /Users/junghwan/Desktop/aws-debut/packages/web-shell/.next/BUILD_ID

# CDK synth output
ls /Users/junghwan/Desktop/aws-debut/packages/infra/cdk.out/*.template.json
```

Run the full test suite as the final verification gate:

```bash
cd /Users/junghwan/Desktop/aws-debut/packages
pnpm -r run test
```

Expected result: 1,500+ assertions passing across all 8 packages. See `build-test-results.md` for the 2026-07-28 baseline counts.

## Troubleshooting

**`Cannot find module '@aws-debut/data-contracts'`**
The `data-contracts` package has not been compiled. Run `pnpm --filter data-contracts run build` first, or run `pnpm -r run build` in dependency order.

**TypeScript errors after rebase**
Generated code from `code-generation-plan.md` stubs may have drifted from type definitions. Run `pnpm -r run typecheck` to surface all errors, then cross-reference the relevant unit's `code-summary.md` for the expected interface signatures.

**`pnpm install` fails with EACCES**
You have a permission issue on the pnpm store. Run `pnpm store path` to find the store location and ensure your user has write access.

**Docker Compose services unhealthy**
```bash
cd /Users/junghwan/Desktop/aws-debut
docker compose logs postgres   # Check PostgreSQL startup errors
docker compose logs redis      # Check Redis startup errors
```
Ensure ports 5432 and 6379 are not already in use by local instances.

**`cdk synth` fails with missing asset**
The infra CDK stacks reference Lambda handler bundles. Run `pnpm -r run build` before `cdk synth` to ensure all handler dist files exist.
