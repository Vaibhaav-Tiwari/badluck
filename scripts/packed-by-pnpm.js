// Runs before a package is packed. In the repository, packages point to their sources and to each
// other; pnpm replaces that by what users need, and npm does not.
if (!/pnpm/.test(process.env.npm_config_user_agent ?? "")) {
  console.error("Pack with pnpm, or the package will not work: pnpm tarballs, then npm publish.");
  process.exit(1);
}
