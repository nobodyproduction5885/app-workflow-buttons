export type EventMap = object;
export type EventListener<TPayload> = (payload: TPayload) => void;
export interface EventListenerError<TEvents extends EventMap> {
    readonly type: keyof TEvents;
    readonly payload: TEvents[keyof TEvents];
    readonly error: unknown;
}
export interface EventBusOptions<TEvents extends EventMap> {
    readonly onListenerError?: (failure: EventListenerError<TEvents>) => void;
}
export declare class EventBus<TEvents extends EventMap> {
    #private;
    constructor(options?: EventBusOptions<TEvents>);
    on<TKey extends keyof TEvents>(type: TKey, listener: EventListener<TEvents[TKey]>): () => void;
    once<TKey extends keyof TEvents>(type: TKey, listener: EventListener<TEvents[TKey]>): () => void;
    off<TKey extends keyof TEvents>(type: TKey, listener: EventListener<TEvents[TKey]>): void;
    emit<TKey extends keyof TEvents>(type: TKey, payload: TEvents[TKey]): void;
    clear<TKey extends keyof TEvents>(type?: TKey): void;
    listenerCount<TKey extends keyof TEvents>(type: TKey): number;
}
export declare function createEventBus<TEvents extends EventMap>(options?: EventBusOptions<TEvents>): EventBus<TEvents>;
