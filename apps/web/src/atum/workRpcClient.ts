import type { EnvironmentSupervisor } from "@t3tools/client-runtime/connection";
import { subscribe } from "@t3tools/client-runtime/rpc";
import {
  createEnvironmentRpcCommand,
  type AtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkWsRpcGroup } from "@t3tools/shared/workRpc";
import type * as Effect from "effect/Effect";
import type * as RpcClient from "effect/rpc/RpcClient";
import type * as Stream from "effect/Stream";

import { connectionAtomRuntime } from "../connection/runtime";

export type WorkWsRpcClient = RpcClient.FromGroup<typeof WorkWsRpcGroup>;
export type WorkWsRpcTag = keyof WorkWsRpcClient & string;

type WorkRpcMethod<Tag extends WorkWsRpcTag> = WorkWsRpcClient[Tag];
type WorkRpcInput<Tag extends WorkWsRpcTag> = Parameters<WorkRpcMethod<Tag>>[0];

type WorkRpcSuccess<Tag extends WorkWsRpcTag> =
  WorkRpcMethod<Tag> extends (input: any, options?: any) => Effect.Effect<infer A, any, any>
    ? A
    : never;

type WorkRpcFailure<Tag extends WorkWsRpcTag> =
  WorkRpcMethod<Tag> extends (input: any, options?: any) => Effect.Effect<any, infer E, any>
    ? E
    : never;

type WorkRpcStreamValue<Tag extends WorkWsRpcTag> =
  WorkRpcMethod<Tag> extends (input: any, options?: any) => Stream.Stream<infer A, any, any>
    ? A
    : never;

type WorkRpcStreamFailure<Tag extends WorkWsRpcTag> =
  WorkRpcMethod<Tag> extends (input: any, options?: any) => Stream.Stream<any, infer E, any>
    ? E
    : never;

type WorkRpcUnaryCommand<Tag extends WorkWsRpcTag> = AtomCommand<
  { readonly environmentId: EnvironmentId; readonly input: WorkRpcInput<Tag> },
  WorkRpcSuccess<Tag>,
  WorkRpcFailure<Tag> | Error
>;

export function createWorkRpcCommand<Tag extends WorkWsRpcTag>(options: {
  readonly label: string;
  readonly tag: Tag;
}): WorkRpcUnaryCommand<Tag> {
  return (
    createEnvironmentRpcCommand as unknown as (
      runtime: typeof connectionAtomRuntime,
      opts: { readonly label: string; readonly tag: string },
    ) => WorkRpcUnaryCommand<Tag>
  )(connectionAtomRuntime, options);
}

export function subscribeWorkRpc<Tag extends WorkWsRpcTag>(
  tag: Tag,
  input: WorkRpcInput<Tag>,
): Stream.Stream<
  WorkRpcStreamValue<Tag>,
  WorkRpcStreamFailure<Tag>,
  EnvironmentSupervisor.EnvironmentSupervisor
> {
  return (
    subscribe as unknown as (
      t: Tag,
      i: WorkRpcInput<Tag>,
    ) => Stream.Stream<
      WorkRpcStreamValue<Tag>,
      WorkRpcStreamFailure<Tag>,
      EnvironmentSupervisor.EnvironmentSupervisor
    >
  )(tag, input);
}
