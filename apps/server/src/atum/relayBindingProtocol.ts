import * as Schema from "effect/Schema";

export const RELAY_BINDING_HEADER = "x-atum-work-binding";
/**
 * Private to the scoped relay. On a bound `initialize` the request may name one launch, and the
 * response says `v1` when this server can check such a launch and `verified` when it is the
 * caller's own original launch.
 */
export const RELAY_ORIGINAL_HEADER = "x-atum-work-original";
export const RELAY_BINDING_PATH = "/api/connect/relay-binding";
export const RELAY_BINDING_DOMAIN = "atum.company-base-mac.v1\0PossessionProof\0";

const uuid = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u),
);
const digest = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

/** Only Desktop Main can ask the linked environment to co-sign a device binding. */
export const RelayBindingStatement = Schema.Struct({
  operation: Schema.Literal("company_base_mac_set"),
  companyId: uuid,
  deviceServiceId: uuid,
  enrollmentId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9:._-]{1,128}$/u)),
  enrollmentEpoch: Schema.Int.check(Schema.isGreaterThan(0)),
  environmentId: uuid,
  environmentKeySha256: digest,
  expectedEpoch: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  endpoint: Schema.String.check(Schema.isPattern(/^https:\/\/[a-z0-9.-]+$/u)),
  bodyDigest: digest,
  nonce: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{22,128}$/u)),
  expiresAt: Schema.Int,
});
