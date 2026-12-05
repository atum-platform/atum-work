import type { ActivePanelContext, ThreadId, WorkPanelOpenRequest } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

const MAX_TRACKED_THREADS = 512;
const MAX_OPEN_FILE_PATHS = 32;

const mergeOpenRequestIntoPanel = (
  previous: ActivePanelContext | undefined,
  request: WorkPanelOpenRequest,
): ActivePanelContext => {
  const existingPaths = previous?.openFilePaths ?? [];
  const openFilePaths = existingPaths.includes(request.relativePath)
    ? existingPaths
    : [request.relativePath, ...existingPaths].slice(0, MAX_OPEN_FILE_PATHS);
  const previousActive =
    previous?.activeFile?.relativePath === request.relativePath ? previous.activeFile : undefined;
  return {
    isOpen: true,
    activeSurfaceId: `file:${request.relativePath}`,
    activeFile: {
      relativePath: request.relativePath,
      ...(request.slide !== undefined
        ? { slideIndex: request.slide }
        : previousActive?.slideIndex !== undefined
          ? { slideIndex: previousActive.slideIndex }
          : {}),
      ...(previousActive?.slideCount !== undefined
        ? { slideCount: previousActive.slideCount }
        : {}),
      ...(request.page !== undefined
        ? { pageNumber: request.page }
        : previousActive?.pageNumber !== undefined
          ? { pageNumber: previousActive.pageNumber }
          : {}),
      ...(request.sheet !== undefined
        ? { sheetName: request.sheet }
        : previousActive?.sheetName !== undefined
          ? { sheetName: previousActive.sheetName }
          : {}),
      ...(previousActive?.selection !== undefined ? { selection: previousActive.selection } : {}),
    },
    openFilePaths,
  };
};

export class WorkPanelService extends Context.Service<
  WorkPanelService,
  {
    readonly recordContext: (threadId: ThreadId, panel: ActivePanelContext) => Effect.Effect<void>;
    readonly getContext: (threadId: ThreadId) => Effect.Effect<ActivePanelContext | undefined>;
    readonly publishOpenFile: (request: WorkPanelOpenRequest) => Effect.Effect<void>;
    readonly subscribeOpenFile: (threadId: ThreadId) => Stream.Stream<WorkPanelOpenRequest>;
  }
>()("t3/project/WorkPanelService") {}

const make = Effect.gen(function* () {
  const panelByThreadId = new Map<ThreadId, ActivePanelContext>();
  const openFilePubSub = yield* PubSub.unbounded<WorkPanelOpenRequest>();

  const setTracked = (threadId: ThreadId, panel: ActivePanelContext) => {
    panelByThreadId.delete(threadId);
    panelByThreadId.set(threadId, panel);
    if (panelByThreadId.size > MAX_TRACKED_THREADS) {
      for (const oldest of panelByThreadId.keys()) {
        panelByThreadId.delete(oldest);
        if (panelByThreadId.size <= MAX_TRACKED_THREADS) break;
      }
    }
  };

  return WorkPanelService.of({
    recordContext: Effect.fn("WorkPanelService.recordContext")((threadId, panel) =>
      Effect.sync(() => setTracked(threadId, panel)),
    ),
    getContext: Effect.fn("WorkPanelService.getContext")((threadId) =>
      Effect.sync(() => panelByThreadId.get(threadId)),
    ),
    publishOpenFile: Effect.fn("WorkPanelService.publishOpenFile")(function* (
      request: WorkPanelOpenRequest,
    ) {
      setTracked(
        request.threadId,
        mergeOpenRequestIntoPanel(panelByThreadId.get(request.threadId), request),
      );
      yield* PubSub.publish(openFilePubSub, request);
    }),
    subscribeOpenFile: (threadId) =>
      Stream.unwrap(
        Effect.map(PubSub.subscribe(openFilePubSub), (subscription) =>
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((request) => request.threadId === threadId),
          ),
        ),
      ),
  });
});

export const layer = Layer.effect(WorkPanelService, make);
