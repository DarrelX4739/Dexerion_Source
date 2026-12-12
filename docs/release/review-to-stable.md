# Dexerion: from a tested review to stable

Do not point the public download pages at Actions artifacts. They are private
review evidence in the sense that they are not public releases; on a public
repository, a signed-in GitHub user may still be able to download them. A
commit containing `[installer-review]` on `review/dec07-native-qa` runs both
installers with no production key or publishing. The publisher still runs only
on an authorized push to `main` in the protected release environment.

## Review

1. Verify the full pushed commit and exact Windows and Linux qualification:
   browser checks, exact profile migration, and staged signed update tests.
2. In **Build branded Windows and Linux installers**, check both artifact
   provenance receipts, installer hashes, app versions, and install/update
   smoke logs. Download the archive for the intended platform, not the
   default Electron installer or a development build. Test Welcome, options,
   installation, normal launch and removal in a disposable account.
3. Record Windows client and Linux desktop coverage separately from GitHub's
   hosted runners. If a platform refuses an unsigned program, leave its
   security settings intact. Use a trusted build or record the restriction.

## Before Darrel approves the live release

- Confirm the published GitHub Latest pointer and predecessor history. The
  legacy Windows-only v1.0.0 is an intentional one-time transition, not a
  general fallback; the guarded bootstrap must be explicitly configured
  where appropriate.
- Verify the public update key and the protected signing secret match by
  signing a controlled test manifest. Never reveal or copy the private key.
  Check the configured Windows release trust policy. If trusted
  Authenticode is required, produce signed Windows artifacts on an approved
  signing host; a Dexerion manifest is not a Windows publisher signature.
- Review the exact commit, release name, attribution, Windows and Linux
  scope, hashes, support/rollback procedure, and user-facing install caveats.
  Do not claim that mock/staged tests checked the public feed.

## After explicit publication approval

Push only the approved exact tip to main using the normal branch protections.
Verify the protected publisher admitted both matching installers, checksummed
the remote draft, verified the stable predecessor and then made that one
release Latest. Verify both public download URLs and the signed manifest from
a clean client. Verify upgrade and restart from a previously installed,
supported version, and current-version no-op. Do not modify a signed live
manifest or release payload in place to work around a failed gate.
