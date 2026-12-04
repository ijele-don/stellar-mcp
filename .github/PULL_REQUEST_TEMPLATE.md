## Summary

<!-- Describe what this PR changes and why. -->

## Related Issue

<!-- Fixes #(issue) -->

## Type of Change

- [ ] Bug fix
- [ ] New feature / MCP tool
- [ ] Refactor / performance improvement
- [ ] Documentation
- [ ] Tests / CI

## Testing

- [ ] `npm run typecheck` passes
- [ ] `npm run build` passes
- [ ] `npm test` passes
- [ ] `npm run test:testnet` passes (optional, if network/RPC/spec behavior changed)

## Contributor Checklist

- [ ] No `console.log` or `stdout` writes added (all logging uses `src/logger.ts` on `stderr`)
- [ ] Mainnet safety defaults (`ALLOW_MAINNET_WRITES=false` / `assertWriteAllowed`) are preserved
- [ ] Unit tests are offline and deterministic
- [ ] `README.md` is updated if tools, resources, prompts, or configuration changed
