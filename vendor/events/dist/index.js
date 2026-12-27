export class EventBus {
    #listeners = new Map();
    #onListenerError;
    constructor(options = {}) {
        this.#onListenerError = options.onListenerError;
    }
    on(type, listener) {
        const listeners = this.#listeners.get(type) ?? new Set();
        listeners.add(listener);
        this.#listeners.set(type, listeners);
        return () => this.off(type, listener);
    }
    once(type, listener) {
        const wrapper = (payload) => {
            this.off(type, wrapper);
            listener(payload);
        };
        return this.on(type, wrapper);
    }
    off(type, listener) {
        const listeners = this.#listeners.get(type);
        listeners?.delete(listener);
        if (listeners?.size === 0)
            this.#listeners.delete(type);
    }
    emit(type, payload) {
        const snapshot = [...(this.#listeners.get(type) ?? [])];
        for (const listener of snapshot) {
            try {
                listener(payload);
            }
            catch (error) {
                try {
                    this.#onListenerError?.({ type, payload, error });
                }
                catch {
                    // Error reporting is isolated so one observer cannot stop delivery.
                }
            }
        }
    }
    clear(type) {
        if (type === undefined)
            this.#listeners.clear();
        else
            this.#listeners.delete(type);
    }
    listenerCount(type) {
        return this.#listeners.get(type)?.size ?? 0;
    }
}
export function createEventBus(options) {
    return new EventBus(options);
}
