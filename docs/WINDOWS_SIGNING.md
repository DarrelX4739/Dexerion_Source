# Windows release signing operator guide

The package builder supports an **explicit** Windows SDK SignTool mode. No
branch, manual GitHub dispatch, or default package build uses it. This is an
operator path, not an enabled production signer. Never configure a key or
publish an installer without separate authorization. This guide covers the
**Authenticode** release policy only. For GitHub distribution where Windows may
show an unknown-publisher warning, see the separate protected
[Dexerion-signed manifest policy](AUTO_UPDATE.md). Both policies require
Ed25519 verification for automatic updates.

## Prerequisites

- Use a disposable Windows x64 VM with the Windows SDK (versioned x64
  SignTool), PowerShell 7, Node 24, and .NET Framework 4.8. Check out the exact
  reviewed release commit and install its locked dependencies with
  `npm ci --include=dev` from `code/build`.
- A Windows code-signing provider must have provisioned a publicly trusted
  certificate in the job account's `Cert:\CurrentUser\My` store with signing
  through a non-exportable key held by its hardware or managed hardware
  provider. The provider must support unattended signing for automation.
  Do not put PFX files, key passwords, or provisioned signing material into
  the repo, job artifacts, ordinary runners, or developers' profiles.
- Approve the provider's RFC 3161 timestamp URL and certificate independently.
  Use a clean Windows trust store. A locally installed test root is not
  evidence of public trust.
- Set these public values in the signing environment:
  - `DEX_WINDOWS_SIGNING_THUMBPRINT`: the certificate's 40-hex Windows store
    thumbprint used for selection. **This is not the signature digest.**
  - `DEX_WINDOWS_PUBLISHER_SHA256`: the 64-hex SHA-256 fingerprint of the
    approved leaf certificate. Set the same independently approved value for
    the separate `dexerion-stable-updates` publisher; rotate it deliberately.
  - `DEX_WINDOWS_TIMESTAMP_URL`: the approved timestamp authority URL.

From the checkout root (PowerShell):

```powershell
$source = (Get-Location).Path
$commit = (git rev-parse HEAD).Trim()
$out = Join-Path $env:TEMP ('dexerion-signing-' + [guid]::NewGuid())
& ./code/build/installer/branded/ci-build.ps1 -SourceDirectory $source `
  -SourceCommit $commit -ToolingCommit $commit -OutputDirectory $out -SignRelease
```

Use the release job's matching build stamp for an update-enabled production
build. The unsigned normal command still works without any signing variables.
The release build selects one certificate and applies a SHA-256 Authenticode
signature and a SHA-256 RFC 3161 timestamp to each executable. Electron Builder
signs the application after resource edits and before NSIS bundles it. It
then signs the generated uninstaller and stock NSIS in build order. The
branded build embeds the signed NSIS and the hashes of the signed payloads,
signs the wrapper, then writes measurements. The staging helper checks the
embedded hashes plus trust, publisher, timestamp and final file hashes;
failure prevents admission. The separate publisher must still require the
same checks and reject ordinary unsigned build artifacts. Ed25519 manifest
signing stays separate and its private key must not enter the Windows builder.

## Safe automation and rehearsal

Do not register a signing-capable self-hosted runner on a personal public
repository. Runner labels and environment approval alone do not prevent a
different workflow from asking a repo-wide runner to execute code. If moving
to an organization or enterprise with enforceable selected-workflow runner
groups, use a dedicated ephemeral group pinned to the exact approved workflow
ref on protected `main`, and a separate protected main-only signing
environment. Never expose that group or provider identity to pull requests.
See [runner group controls](https://docs.github.com/en/enterprise-cloud@latest/actions/how-tos/manage-runners/self-hosted-runners/manage-access).

Another path is an eligible hosted signing provider that accepts GitHub OIDC,
with the signing role scoped to the single approved certificate profile and
the OIDC subject restricted to a protected main-only environment. If using
[Microsoft Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart),
verify account and region eligibility first. Its public-trust certificates
rotate, so the existing fixed fingerprint gate does **not** support that
service. Any integration must separately implement and test a durable,
profile-specific EKU pin within the provider's publicly trusted chain, along
with Authenticode and timestamp verification. Do not substitute a publisher
display name or a generic provider EKU for that check. See [Microsoft's
certificate lifecycle and durable profile identity](https://learn.microsoft.com/en-us/azure/artifact-signing/concept-certificate-management).

Run these first in an isolated checkout, with no certificate or credentials:

```text
node --test .github/updates/windows-release-trust.test.cjs code/build/installer/branded/windows-signing.test.cjs
```

The existing isolated mock rehearsal uses a throwaway self-signed identity to
exercise integrity and failure without public trust. It cannot prove that a
production provider works or that a package is publicly trusted. Once a
provider is approved, stage a no-publication test on disposable Windows and
run the existing installer/update smoke, then verify the app, NSIS and wrapper
on clean Windows without custom roots. Use the tested stage/hash receipt for
any separately authorized publication. See [Microsoft SignTool](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool).
