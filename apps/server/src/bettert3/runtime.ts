import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as AutomaticExecutionLifecycleService from "./AutomaticExecutionLifecycleService.ts";
import * as Marketing from "../marketing/MarketingService.ts";
import * as FactoryService from "../factory/FactoryService.ts";
import * as AutomationExecutionService from "../mation/AutomationExecutionService.ts";
import * as ChatExpiryReservations from "../mation/ChatExpiryReservations.ts";
import * as MationScheduledTasks from "../mation/ScheduledTasks.ts";
import * as CloudThreadService from "../orchestration-v2/CloudThreadService.ts";
import type * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import type * as EventSink from "../orchestration-v2/EventSink.ts";
import type * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ExecutionRequestService from "../orchestration-v2/ExecutionRequestService.ts";
import type * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import type * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadLifecycleService from "../orchestration-v2/ThreadLifecycleService.ts";
import type * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PaiService from "../pai/PaiService.ts";
import type * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import type * as ProjectService from "../project/ProjectService.ts";
import * as CodexCloudChats from "../provider/CodexCloudChats.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ScheduledTaskSnooze from "./scheduledTaskSnooze.ts";
import type * as SecretRequests from "../secrets/SecretRequests.ts";
import * as TodoService from "../todo/TodoService.ts";
import * as TodoSnooze from "./todoSnooze.ts";

export const layerCodexCloudChats = CodexCloudChats.layer;

// A connection can precede migration. Only explicit cutover stops legacy timers.
export const layerScheduledTaskOwner = Layer.unwrap(
  HostProcess.Environment.pipe(
    Effect.map(
      (
        variables,
      ): Layer.Layer<
        ScheduledTaskService.ScheduledTaskService,
        never,
        | Layer.Services<typeof ScheduledTaskService.layer>
        | Layer.Services<typeof MationScheduledTasks.layer>
      > =>
        variables.MATION_OWNS_SCHEDULES === "1"
          ? MationScheduledTasks.layer
          : ScheduledTaskService.layer,
    ),
  ),
);

export const makeBetterT3Services = <
  EProject,
  RProject,
  EEventSink,
  REventSink,
  EEventStore,
  REventStore,
  ECommandReceiptStore,
  RCommandReceiptStore,
  EOrchestrator,
  ROrchestrator,
  EThreadManagement,
  RThreadManagement,
  EManagedProjectFolders,
  RManagedProjectFolders,
  EThreadLaunch,
  RThreadLaunch,
  ESecretRequests,
  RSecretRequests,
>(deps: {
  readonly layerProjectService: Layer.Layer<ProjectService.ProjectService, EProject, RProject>;
  readonly layerEventSink: Layer.Layer<EventSink.EventSinkV2, EEventSink, REventSink>;
  readonly layerEventStore: Layer.Layer<EventStore.EventStoreV2, EEventStore, REventStore>;
  readonly layerCommandReceiptStore: Layer.Layer<
    CommandReceiptStore.CommandReceiptStoreV2,
    ECommandReceiptStore,
    RCommandReceiptStore
  >;
  readonly layerOrchestrator: Layer.Layer<
    Orchestrator.OrchestratorV2,
    EOrchestrator,
    ROrchestrator
  >;
  readonly layerThreadManagement: Layer.Layer<
    ThreadManagementService.ThreadManagementService,
    EThreadManagement,
    RThreadManagement
  >;
  readonly layerManagedProjectFolders: Layer.Layer<
    ManagedProjectFolders.ManagedProjectFolders,
    EManagedProjectFolders,
    RManagedProjectFolders
  >;
  readonly layerThreadLaunch: Layer.Layer<
    ThreadLaunchService.ThreadLaunchService,
    EThreadLaunch,
    RThreadLaunch
  >;
  readonly layerSecretRequests: Layer.Layer<
    SecretRequests.SecretRequests,
    ESecretRequests,
    RSecretRequests
  >;
}) => {
  const layerThreadLifecycleProvided = ThreadLifecycleService.layer.pipe(
    Layer.provide(deps.layerThreadManagement),
  );
  const layerExecutionLifecycle = AutomaticExecutionLifecycleService.layer;
  const layerExecutionRequestsProvided = ExecutionRequestService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerExecutionLifecycle,
        deps.layerThreadLaunch,
        deps.layerThreadManagement,
        deps.layerCommandReceiptStore,
        deps.layerEventStore,
      ).pipe(Layer.provideMerge(deps.layerProjectService)),
    ),
  );
  const layerMationProvided = AutomationExecutionService.layer.pipe(
    Layer.provide(layerExecutionRequestsProvided),
  );
  const layerScheduledTaskProvided = ScheduledTaskSnooze.layerWithScheduledTaskSnooze.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerScheduledTaskOwner.pipe(
          Layer.provide(
            Layer.mergeAll(
              deps.layerThreadLaunch,
              deps.layerThreadManagement,
              deps.layerManagedProjectFolders,
              deps.layerSecretRequests,
              layerMationProvided,
            ),
          ),
        ),
        deps.layerThreadManagement,
      ),
    ),
  );
  const layerMarketingProvided = Marketing.layer.pipe(
    Layer.provide(
      Layer.mergeAll(deps.layerThreadManagement, deps.layerThreadLaunch).pipe(
        Layer.provideMerge(deps.layerProjectService),
      ),
    ),
  );
  const layerTodoProvided = TodoSnooze.layerWithTodoSnooze.pipe(
    Layer.provide(Layer.mergeAll(TodoService.layer, deps.layerThreadManagement)),
  );
  const layerPaiProvided = TodoSnooze.layerWithPaiTodoReturnSnooze.pipe(
    Layer.provide(
      Layer.mergeAll(
        PaiService.layer.pipe(Layer.provide(layerMationProvided)),
        layerTodoProvided,
        deps.layerThreadManagement,
      ),
    ),
  );
  const layerChatExpiryReservationsProvided = ChatExpiryReservations.layer.pipe(
    Layer.provide(layerMationProvided),
  );
  const layerProduction = Layer.mergeAll(
    layerExecutionLifecycle,
    layerThreadLifecycleProvided,
    layerExecutionRequestsProvided,
    layerMationProvided,
    layerChatExpiryReservationsProvided,
    layerMarketingProvided,
    layerTodoProvided,
    FactoryService.layer,
    layerPaiProvided,
  );
  const layerCloudThreads = CloudThreadService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ProjectionStore.layer,
        deps.layerThreadLaunch,
        ThreadCommandExecutor.layer,
        deps.layerOrchestrator,
        deps.layerManagedProjectFolders,
        deps.layerEventSink,
      ),
    ),
  );
  return {
    layerScheduledTaskProvided,
    layerProduction,
    layerCloudThreads,
  };
};
