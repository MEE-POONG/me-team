import type {ServerResponse} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import type {ChangeStream, Db} from 'mongodb';

export type DataChange = {
  ns: {coll:string};
  documentKey: {_id:unknown};
  operationType:string;
  fullDocument?: Record<string,unknown>;
  updateDescription?: {updatedFields?:Record<string,unknown>; removedFields?:string[]};
};

type Subscription = {
  authorized:()=>Promise<boolean>;
  accepts:(topic:string,change:DataChange)=>boolean | Promise<boolean>;
  initial?:string;
};

export function dataEvents(db:Db, topics:Readonly<Record<string,string>>, shutdown?:AbortSignal, fields:string[] = []) {
  const subscribers = new Set<{signal:(name:string)=>void; accepts:Subscription['accepts']; initial:string}>();
  let running = false;
  let ready = false;
  let stream:ChangeStream<DataChange,DataChange> | undefined;

  async function watch() {
    running = true;
    try {
      while (subscribers.size) {
        try {
          const clock = await db.command({hello:1},{timeoutMS:8000});
          if (!subscribers.size) break;
          const startAtOperationTime = clock.operationTime ?? clock.$clusterTime?.clusterTime;
          stream = db.watch<DataChange,DataChange>([
            {$match:{'ns.coll':{$in:Object.keys(topics)},operationType:{$in:['insert','update','replace','delete']}}},
            {$project:{ns:1,documentKey:1,operationType:1,...(fields.length ? {updateDescription:1} : {}),
              ...Object.fromEntries(fields.map(field=>['fullDocument.' + field,1]))}},
          ],{startAtOperationTime,...(fields.length ? {fullDocument:'updateLookup'} : {})});
          // Open the cursor before telling clients to catch up after a gap.
          const first = await stream.tryNext();
          if (first) await publish(first);
          ready = true;
          for (const subscriber of subscribers) subscriber.signal(subscriber.initial);
          for await (const change of stream) await publish(change);
        } catch {
          ready = false;
          if (subscribers.size) await delay(3000,undefined,{ref:false});
        } finally {
          ready = false;
          await stream?.close().catch(()=>{});
          stream = undefined;
        }
      }
    } finally {
      running = false;
    }
  }

  async function publish(change:DataChange) {
    const topic = topics[change.ns.coll];
    await Promise.allSettled([...subscribers].map(async subscriber=>{
      if (await subscriber.accepts(topic,change)) subscriber.signal(topic);
    }));
  }

  return (res:ServerResponse,{authorized,accepts,initial = 'sync'}:Subscription) => {
    if (res.destroyed) return;
    if (shutdown?.aborted) { res.statusCode = 503; res.end(); return; }
    res.setHeader('Content-Type','text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control','no-cache, no-store, no-transform');
    res.setHeader('X-Accel-Buffering','no');
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    const pending = new Set<string>();
    let sending = false;
    let timer:ReturnType<typeof setTimeout> | undefined;
    function schedule() {
      if (sending || timer || res.destroyed || res.writableEnded) return;
      timer = setTimeout(()=>{ timer = undefined; void send(); },150);
      timer.unref();
    }
    async function send() {
      sending = true;
      try {
        if (!await authorized()) {
          if (!res.destroyed) res.end('event: session-ended\ndata: {}\n\n');
          return;
        }
        if (res.destroyed || res.writableEnded) return;
        const payload = [...pending].map(name=>`event: ${name}\ndata: {}\n\n`).join('');
        pending.clear();
        if (!res.write(payload || ': heartbeat\n\n')) res.destroy();
      } catch {
        res.end();
      } finally {
        sending = false;
        if (pending.size) schedule();
      }
    }
    const subscriber = {initial, accepts, signal:(name:string)=>{ pending.add(name); schedule(); }};
    const heartbeat = setInterval(schedule,25000);
    heartbeat.unref();
    subscribers.add(subscriber);
    const stop = ()=>res.end();
    shutdown?.addEventListener('abort',stop,{once:true});
    res.once('close',()=>{
      shutdown?.removeEventListener('abort',stop);
      clearInterval(heartbeat);
      clearTimeout(timer);
      subscribers.delete(subscriber);
      if (!subscribers.size) void stream?.close().catch(()=>{});
    });
    if (ready || initial === 'feedback') subscriber.signal(initial);
    if (!running) void watch();
  };
}
