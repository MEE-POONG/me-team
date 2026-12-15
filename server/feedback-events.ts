import type { ServerResponse } from 'node:http';
import type { ChangeStream, Db } from 'mongodb';
import { setTimeout as delay } from 'node:timers/promises';

type Subscriber = {accountId?:string; signal:()=>void};

export function feedbackEvents(db:Db, shutdown?:AbortSignal) {
  const subscribers = new Set<Subscriber>();
  let running = false;
  let stream:ChangeStream | undefined;

  async function watch() {
    running = true;
    try {
      while (subscribers.size) {
        try {
          const clock = await db.command({hello:1},{timeoutMS:8000});
          if (!subscribers.size) break;
          // Capture changes that arrive between the refresh signal and opening the cursor.
          stream = db.collection('feedback').watch([
            {$match:{operationType:{$in:['insert','update','replace']}}},
            {$project:{'fullDocument.accountId':1}},
          ],{fullDocument:'updateLookup',startAtOperationTime:clock.operationTime ?? clock.$clusterTime?.clusterTime});
          for (const subscriber of subscribers) subscriber.signal();
          for await (const change of stream) {
            const accountId = (change as {fullDocument?:{accountId?:string}}).fullDocument?.accountId;
            for (const subscriber of subscribers) {
              if (!subscriber.accountId || subscriber.accountId === accountId) subscriber.signal();
            }
          }
        } catch {
          if (subscribers.size) await delay(3000,undefined,{ref:false});
        } finally {
          await stream?.close().catch(()=>{});
          stream = undefined;
        }
      }
    } finally {
      running = false;
    }
  }

  return (res:ServerResponse, authorized:()=>Promise<boolean>, accountId?:string) => {
    if (res.destroyed) return;
    if (shutdown?.aborted) { res.statusCode = 503; res.end(); return; }
    res.setHeader('Content-Type','text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control','no-cache, no-store, no-transform');
    res.setHeader('X-Accel-Buffering','no');
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    let checking = false;
    let changed = false;
    async function send() {
      if (checking || res.destroyed || res.writableEnded) return;
      checking = true;
      try {
        if (!await authorized()) {
          if (!res.destroyed) res.end('event: session-ended\ndata: {}\n\n');
          return;
        }
        if (res.destroyed || res.writableEnded) return;
        const event = changed ? 'event: feedback\ndata: {}\n\n' : ': heartbeat\n\n';
        changed = false;
        if (!res.write(event)) res.destroy();
      } catch {
        res.end();
      } finally {
        checking = false;
      }
    }
    const subscriber = {accountId, signal:()=>{ changed = true; void send(); }};
    const heartbeat = setInterval(()=>void send(),25000);
    heartbeat.unref();
    subscribers.add(subscriber);
    const stop = ()=>res.end();
    shutdown?.addEventListener('abort',stop,{once:true});
    res.once('close',()=>{
      shutdown?.removeEventListener('abort',stop);
      clearInterval(heartbeat);
      subscribers.delete(subscriber);
      if (!subscribers.size) void stream?.close().catch(()=>{});
    });
    subscriber.signal();
    if (!running) void watch();
  };
}
