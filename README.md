# Xiao Ai signed theme updates

This branch serves signed theme-only update bundles for the local Xiao Ai launcher. Version 0.2.0 targets the verified Codex runtime 26.1123.101703; it does not claim compatibility with newer native runtimes.

The client pins an Ed25519 public key, verifies the entire compressed payload and each build file, checks its storage budget, and prepares a verified rollback before installation. A running Codex process is never overwritten. The independent updater remains available when the main application cannot start.

No Codex binaries, personal profiles, conversations, backgrounds, credentials, or private signing keys are published here. The main branch is unchanged.
