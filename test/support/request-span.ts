// A stand-in for the HttpInstrumentation server span in in-process route
// tests. Under the telemetry preload the Node SDK registers an async-hooks
// context manager and every request runs inside its server span; here the
// test registers an AsyncLocalStorage one and opens the "request span" itself.
import { AsyncLocalStorage } from "node:async_hooks";
import {
  context,
  ROOT_CONTEXT,
  trace,
  type Context,
  type ContextManager,
  type Span,
} from "@opentelemetry/api";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
  type ReadableSpan,
} from "@opentelemetry/sdk-trace";

class AsyncLocalStorageContextManager implements ContextManager {
  private readonly storage = new AsyncLocalStorage<Context>();

  active(): Context {
    return this.storage.getStore() ?? ROOT_CONTEXT;
  }

  with<A extends unknown[], F extends (...args: A) => ReturnType<F>>(
    ctx: Context,
    fn: F,
    thisArg?: ThisParameterType<F>,
    ...args: A
  ): ReturnType<F> {
    return this.storage.run(ctx, () => fn.apply(thisArg, args));
  }

  bind<T>(ctx: Context, target: T): T {
    if (typeof target !== "function") return target;
    const run = (...args: unknown[]) =>
      this.with(ctx, target as (...a: unknown[]) => unknown, undefined, ...args);
    return run as T;
  }

  enable(): this {
    return this;
  }

  disable(): this {
    this.storage.disable();
    return this;
  }
}

/** Registers the context manager; call the returned function to unregister it. */
export function enableAsyncContext(): () => void {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager());
  return () => {
    context.disable();
  };
}

/** Runs `send` inside a fresh request span, ends it, and returns it as exported. */
export async function inRequestSpan(send: () => Promise<unknown>): Promise<ReadableSpan> {
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  const span: Span = provider.getTracer("test").startSpan("request");
  await context.with(trace.setSpan(context.active(), span), send);
  span.end();
  const [exported] = exporter.getFinishedSpans();
  if (exported === undefined) throw new Error("the request span was not exported");
  return exported;
}
