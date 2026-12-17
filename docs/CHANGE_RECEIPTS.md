# Change receipts (pilot)

Successful pilot writes can include a version 1 receipt in MCP result metadata at `result._meta["ai.wyre/receipt"]`. The model-facing `content` stays the same. Error results have no receipt. If receipt generation fails, the connector logs the failure and returns the write result.

## Opt-in

| `CHANGE_RECEIPTS` | Behavior |
| --- | --- |
| `off` (default) | Disables receipts and extra reads. |
| `header` | Enables receipts only when `X-Gateway-S2S` has been verified using the configured `CONDUIT_S2S_SECRET` and `X-Conduit-Change-Receipts` is exactly `1`. Without an S2S secret, the opt-in header is ignored. |
| `on` | Enables receipts for every request. Use with stdio or self-hosted single-tenant deployments. |

An invalid setting falls back to `off` and logs one warning. The setting gates receipt emission. Revert tools, when available, are listed and callable in every mode.

## Pilot tools

- `halopsa_tickets_update` reads the ticket before writing and uses the update response as the after-state. It compares only defined fields sent to HaloPSA and lists the names whose values changed. Date-like fields are compared by parsed time when both values parse. If the initial read fails, the receipt lists all sent field names and reports `before_state_unavailable`. An update with no detected changes reports `no_change`. Updates are not yet reversible and otherwise report `revert_tool_pending`.
- `halopsa_tickets_add_action` lists the HaloPSA field names sent, excluding the parent ticket ID. It reports `time_logged` if positive time was sent or `notification_may_have_sent` otherwise. The created action ID is nullable. This tool makes no extra reads.

## Version 1 schema

| Field | Value |
| --- | --- |
| `version` | `1` |
| `receiptId` | Random UUID v4 |
| `vendor` | `halopsa` or `autotask` |
| `tool` | Tool name as called |
| `at` | ISO-8601 UTC completion timestamp |
| `operation` | `create`, `update`, `delete`, or `action` |
| `entity` | Object with `type` and nullable `id`, plus optional `parentType` and `parentId` |
| `changedFields` | Field names sorted in ascending JavaScript string order |
| `reversible` | Boolean indicating whether undo is available |
| `reason` | Reason code for an irreversible receipt. Reversible receipts use `null`. |
| `warnings` | Array of warning codes |
| `undo` | Object with `tool` and `args`, or `null` |
| `undoDigest` | `sha256:<64 lowercase hex characters>`, or `null` |

`reversible` is true exactly when both `undo` and `undoDigest` are non-null. An irreversible receipt requires a reason code. Field values appear only in `undo.args`; Conduit encrypts that object as the undo blob and keeps only field names and IDs at rest.

## Undo digest

`undoDigest` is `"sha256:" + lowercaseHex(SHA-256(UTF-8(canonicalJson(undo.args))))`. Conduit recomputes the digest over the received arguments after JSON-RPC sanitization. A mismatch disables undo.

Canonical JSON uses `JSON.stringify` for null, booleans, strings, and finite numbers. Arrays preserve element order. Objects drop properties whose values are undefined and sort the remaining keys with the default JavaScript sort (UTF-16 code unit order). The serializer adds no whitespace. Unsupported values, including non-finite numbers, functions, bigint, and undefined outside object properties, throw.

Given `{"b":1,"a":[true,null,"x"],"c":{"z":"é","y":2}}`, the canonical JSON and digest are

```text
{"a":[true,null,"x"],"b":1,"c":{"y":2,"z":"é"}}
sha256:cfa183f4b8373ff99b908f3e7d111cda8953de5035f9bf3d83b65d428ef0361c
```

Undo is omitted with `too_large` if a restore or expect string exceeds 1,024 characters or canonical arguments exceed 16,384 UTF-8 bytes. Sensitive field names and strings matching JWT, key prefix, long base64/base64url, or long hex patterns cause `redacted_field`. Email addresses are allowed in the encrypted undo blob.

## Codes

Reason codes are `notification_may_have_sent`, `time_logged`, `not_reversible_operation`, `before_state_unavailable`, `after_state_unavailable`, `field_not_revertible`, `too_large`, `redacted_field`, `undo_disabled_zone`, `no_expect_guard`, `revert_tool_pending`, and `no_change`.

Ticket updates warn with `status_change_may_notify` when `status_id` is listed as changed and `assignment_change_may_notify` when `agent_id` is listed as changed.
