#!/usr/bin/env python3
"""Resumable MCP client, Python 3.6+. One connection/recovery loop per process."""
import sys, os, json, socket, argparse, uuid, threading, time, select, ctypes, resource
from concurrent.futures import ThreadPoolExecutor
parser = argparse.ArgumentParser()
parser.add_argument('--session')
parser.add_argument('--map', '--map-id', dest='map_id')
parser.add_argument('--project', action='store_true')
parser.add_argument('--shared', action='store_true')
opts = parser.parse_args()
ROOT = os.path.expanduser('~/.local/share/workspace-map/sessions')
os.makedirs(ROOT, mode=0o700, exist_ok=True)
with open(os.path.join(os.path.dirname(__file__), 'tools.json')) as f: TOOLS = json.load(f)
BACKGROUND = {'artifactExport', 'write', 'transfer', 'mkdir', 'mkdirPath', 'rename', 'renamePath', 'delete', 'package', 'inventory', 'size', 'search', 'storageScan', 'linkProbe'}
output_lock = threading.Lock()
initialized = threading.Event()
def emit(value):
    with output_lock:
        sys.stdout.write(json.dumps(value, ensure_ascii=True) + '\n')
        sys.stdout.flush()
def notice(data):
    if not initialized.is_set(): return
    emit(dict(jsonrpc='2.0', method='notifications/message', params=dict(level='info', logger='workspace-map', data=data)))
def sessions():
    result = []
    for name in os.listdir(ROOT):
        if not name.endswith('.json'): continue
        try:
            file = os.path.join(ROOT, name)
            if os.stat(file).st_uid != os.getuid(): continue
            with open(file) as f: value = json.load(f)
            os.kill(value['pid'], 0)
            if os.path.exists(value['socket']): result.append(value)
        except (OSError, ValueError, KeyError): pass
    return result
def public_session(s):
    return {k: s.get(k) for k in ('id', 'mapId', 'name', 'state', 'endpoint', 'roots', 'created')}

def project_matches(values, cwd):
    if cwd in ('/', os.path.realpath(os.path.expanduser('~'))):
        return []
    best, matches = -1, []
    for session in values:
        for ref in session.get('roots', []):
            if not session.get('endpoint') or ref.get('endpoint') != session['endpoint']:
                continue
            path = ref.get('path')
            if not path or not os.path.isabs(path):
                continue
            root = os.path.realpath(path)
            if os.path.commonpath((cwd, root)) != root:
                continue
            if len(root) > best:
                best, matches = len(root), []
            if len(root) == best and all(s['id'] != session['id'] for s, _ in matches):
                matches.append((session, ref))
    return matches

class BindingChanged(RuntimeError):
    pass

class MapUnavailable(RuntimeError):
    pass

class Client:
    def __init__(self):
        self.lock = threading.Condition(threading.RLock())
        self.send_lock = threading.Lock()
        self.map_id, self.session = opts.map_id, opts.session
        self.source = 'explicit' if self.map_id or self.session else 'project' if opts.project else 'shared'
        self.unreachable = set()
        self.cwd = os.path.realpath(os.getcwd()) if self.source == 'project' else None
        self.project_root, self.reason = None, None
        self.conn, self.current = None, None
        self.pending = {}
        self.state, self.generation, self.stopped = 'waiting', 0, False
        self.snapshot = None
        self.wake_read, self.wake_write = socket.socketpair()
        self.watch = -1
        try:
            libc = ctypes.CDLL(None, use_errno=True)
            fd = libc.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
            if fd >= 0:
                if libc.inotify_add_watch(fd, ROOT.encode(), 0x00000fcc) >= 0: self.watch = fd
                else: os.close(fd)
        except (AttributeError, OSError): pass
        self.thread = threading.Thread(target=self.supervise, daemon=True)
        self.thread.start()
    def status(self):
        with self.lock:
            return dict(mapId=self.map_id, id=self.current.get('id') if self.current else None,
                        state=self.state, bindingGeneration=self.generation, bindingSource=self.source,
                        launchDirectory=self.cwd, projectRoot=self.project_root, reason=self.reason,
                        pendingRequests=len(self.pending), subscriptions=int(self.state == 'connected'),
                        registryWatch=self.watch >= 0, waitingPoll=self.watch < 0 and self.state == 'waiting',
                        recoveryFlows=int(not self.stopped), snapshot=self.snapshot,
                        resources=self.resources())
    def resources(self):
        usage = resource.getrusage(resource.RUSAGE_SELF)
        rss = usage.ru_maxrss * 1024
        try:
            with open('/proc/self/statm') as f: rss = int(f.read().split()[1]) * os.sysconf('SC_PAGE_SIZE')
        except (OSError, ValueError, IndexError): pass
        return dict(pid=os.getpid(), rss=rss, peakRss=usage.ru_maxrss * 1024,
                    cpuUserMs=usage.ru_utime * 1000, cpuSystemMs=usage.ru_stime * 1000,
                    threads=threading.active_count())
    def wake(self):
        try: self.wake_write.send(b'x')
        except OSError: pass
    def disconnect(self, conn):
        if conn:
            try: conn.shutdown(socket.SHUT_RDWR)
            except OSError: pass
            conn.close()
    def bind(self, map_id=None, session=None):
        with self.lock:
            self.generation += 1
            self.map_id, self.session = map_id, session
            self.source, self.project_root, self.reason = 'manual', None, None
            self.state, self.snapshot = 'waiting', None
            self.current = None
            self.disconnect(self.conn)
            self.lock.notify_all()
        self.wake()
        return self.status()
    def choose(self):
        values = [s for s in sessions() if s.get('state', 'running') == 'running']
        with self.lock:
            if self.source == 'shared':
                self.unreachable.intersection_update(s['id'] for s in values)
                candidates = [s for s in values if s['id'] not in self.unreachable]
                if not candidates:
                    self.state, self.reason = 'waiting', 'no_ready_window'
                    return None
                current = min(candidates, key=lambda s: (s.get('created', 0), s['id']))
                selected = current.get('mapId', current['id'])
                if self.map_id and self.map_id != selected:
                    self.generation += 1
                    self.snapshot = None
                    self.lock.notify_all()
                self.map_id, self.reason = selected, 'connecting'
                return current
            if self.map_id: matches = [s for s in values if s.get('mapId', s['id']) == self.map_id]
            elif self.session: matches = [s for s in values if s['id'] == self.session]
            elif self.source == 'project':
                ranked = project_matches(values, self.cwd)
                matches = [s for s, _ in ranked]
                if len(ranked) == 1:
                    self.project_root = ranked[0][1]
            else:
                self.reason = 'select_map'
                return None
            if len(matches) > 1:
                self.state, self.reason = 'ambiguous', 'ambiguous'
                return None
            if not matches:
                self.state = 'waiting'
                self.reason = 'bound_map_offline' if self.map_id or self.session else 'no_project_match'
                return None
            self.reason = 'connecting'
            # Legacy runtime binding is promoted after its first successful lookup.
            current = matches[0]
            self.map_id = current.get('mapId', current['id'])
            return current
    def fail_pending(self, message):
        for value in self.pending.values():
            value['error'] = ConnectionError(message)
            value['done'].set()
        self.pending.clear()
    def supervise(self):
        while not self.stopped:
            conn = None
            with self.lock:
                current, generation = self.choose(), self.generation
            if current:
                try:
                    conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                    try:
                        conn.connect(current['socket'])
                    except (ConnectionRefusedError, FileNotFoundError):
                        if self.source == 'shared':
                            with self.lock: self.unreachable.add(current['id'])
                        raise
                    attach = uuid.uuid4().hex
                    with self.lock:
                        if generation != self.generation or self.stopped: continue
                        self.conn, self.current, self.state = conn, current, 'restoring'
                    conn.sendall((json.dumps(dict(id=attach, method='clientAttach')) + '\n').encode())
                    with conn.makefile('rb') as stream:
                        while not self.stopped:
                            line = stream.readline(8 * 1024 * 1024 + 1)
                            if not line or len(line) > 8 * 1024 * 1024: break
                            msg = json.loads(line)
                            with self.lock:
                                if generation != self.generation or conn is not self.conn: break
                                if msg.get('id') == attach:
                                    if 'error' in msg: raise RuntimeError(msg['error'])
                                    self.snapshot = msg.get('result')
                                    # Snapshot is published before enabling new requests/events.
                                    notice(dict(type='resumed', mapId=self.map_id, id=current['id'], snapshot=self.snapshot))
                                    self.state, self.reason = 'connected', None
                                    self.lock.notify_all()
                                elif 'id' in msg:
                                    waiter = self.pending.pop(msg['id'], None)
                                    if waiter:
                                        waiter.update(msg)
                                        waiter['done'].set()
                                elif 'event' in msg and self.state == 'connected': notice(msg['event'])
                except (OSError, ValueError, RuntimeError): pass
                finally:
                    self.disconnect(conn)
                    with self.lock:
                        if self.conn is conn:
                            self.conn, self.current = None, None
                            self.fail_pending('Map instance disconnected; operation receipt will be checked on resume')
                            if not self.stopped: self.state = 'waiting'
                            self.lock.notify_all()
                if self.stopped: break
                # Inspect registry immediately after EOF; its closing record may already be replaced.
                next_current = self.choose()
                if next_current and next_current['id'] != current['id']: continue
            if self.stopped: break
            # inotify has no idle poll; fallback polls only while waiting for a map.
            try:
                readers = [self.wake_read] + ([self.watch] if self.watch >= 0 else [])
                ready, _, _ = select.select(readers, [], [], None if self.watch >= 0 else 5)
                if self.wake_read in ready: self.wake_read.recv(4096)
                if self.watch in ready: os.read(self.watch, 65536)
            except (OSError, ValueError):
                if not self.stopped: time.sleep(0.1)
    def unavailable(self):
        available = [public_session(s) for s in sessions() if s.get('state', 'running') == 'running']
        if self.source == 'shared':
            return MapUnavailable(json.dumps(dict(code='MAP_STARTING' if available else 'NO_VSCODE_WINDOW',
                message='正在连接 VS Code 中的 Wayfarer' if available else '等待 VS Code 启动 Wayfarer'), ensure_ascii=False))
        return MapUnavailable(json.dumps(dict(code='MAP_UNAVAILABLE', mapId=self.map_id,
            state=self.state, availableMaps=available,
            reason=self.reason or 'connecting', bindingSource=self.source, projectRoot=self.project_root,
            suggestedMapId=available[0].get('mapId') if len(available) == 1 and
                           available[0].get('mapId') != self.map_id else None,
            message='Open the bound workspace, or confirm a listed map and use map_bind.'), ensure_ascii=False))
    def request(self, method, args, binding, wait_for_resume=False):
        rid = uuid.uuid4().hex
        frame = (json.dumps(dict(id=rid, method=method, args=args)) + '\n').encode()
        if len(frame) > 8 * 1024 * 1024:
            raise ValueError('IPC request exceeds 8 MiB; use file transfer for large content')
        with self.lock:
            while self.state != 'connected' and not self.stopped:
                if binding != self.generation: raise BindingChanged('Map binding changed')
                if not wait_for_resume: raise self.unavailable()
                self.lock.wait()
            if self.stopped: raise RuntimeError('MCP client closed')
            if binding != self.generation: raise BindingChanged('Map binding changed')
            conn = self.conn
            waiter = dict(done=threading.Event())
            self.pending[rid] = waiter
        try:
            with self.send_lock: conn.sendall(frame)
            waiter['done'].wait()
            with self.lock:
                if binding != self.generation: raise BindingChanged('Map binding changed')
            if 'error' in waiter:
                error = waiter['error']
                if isinstance(error, Exception): raise error
                raise RuntimeError(error)
            return waiter.get('result')
        except OSError as error:
            self.disconnect(conn)
            raise ConnectionError(str(error))
        finally:
            with self.lock: self.pending.pop(rid, None)
    def rpc(self, method, args):
        args = dict(args)
        if method in BACKGROUND: args.setdefault('operationId', uuid.uuid4().hex)
        with self.lock:
            if self.source == 'shared' and self.state != 'connected':
                self.wake()
                self.lock.wait_for(lambda: self.state == 'connected' or self.stopped, timeout=2)
            binding = self.generation
            owner = self.map_id
            if not self.map_id and not self.session: raise self.unavailable()
        interrupted = False
        reconnected = False
        while True:
            try:
                if interrupted:
                    original = self.request('operation', dict(operationId=args['operationId']), binding, wait_for_resume=True)
                    if original: return original
                return self.request(method, args, binding)
            except (ConnectionError, BindingChanged):
                if self.source == 'shared' and method in ('endpoints', 'inferenceServices') and not reconnected:
                    reconnected = True
                    with self.lock:
                        self.wake()
                        self.lock.wait_for(lambda: self.state == 'connected' or self.stopped, timeout=2)
                        binding = self.generation
                    continue
                if method not in BACKGROUND: raise
                if self.source == 'shared':
                    raise RuntimeError(json.dumps(dict(code='RECEIPT_PENDING', mapId=owner,
                        operationId=args['operationId'], message='原窗口的操作结果待核对'), ensure_ascii=False))
                interrupted = True
    def close(self):
        with self.lock:
            self.stopped, self.state = True, 'closed'
            self.fail_pending('MCP client closed')
            self.disconnect(self.conn)
            self.lock.notify_all()
        self.wake()
        self.thread.join()
        if self.watch >= 0: os.close(self.watch)
        self.wake_read.close()
        self.wake_write.close()
client = Client()
def handle(message):
    mid, method, params = message.get('id'), message.get('method'), message.get('params', {})
    if mid is None:
        if method == 'notifications/initialized': initialized.set()
        return
    try:
        if method == 'initialize':
            target = opts.map_id or opts.session
            result = dict(protocolVersion=params.get('protocolVersion') if params.get('protocolVersion') in ('2024-11-05', '2025-03-26', '2025-06-18') else '2025-06-18', capabilities=dict(tools=dict(listChanged=False), logging={}), serverInfo=dict(name='workspace-map', version='0.18.0-preview.2'), instructions=('Bound to map ' + target + '. Switch maps only on explicit user request. ' if target else 'Use map_connection to inspect the project binding. Ask the user to select an ambiguous workspace. ' if opts.project else 'Clients discover an active Wayfarer map automatically. ') + 'Long operations return a durable job and operationId. Resume queries the original receipt before submitting again. Paths and permissions belong to each endpoint. Window mode sends Windows deletions to the recycle bin. Linux/WSL window-mode deletions are permanent. Independent Host trial tools report unsupported operations.')
        elif method in ('ping', 'logging/setLevel'): result = {}
        elif method == 'tools/list': result = dict(tools=[t for t in TOOLS if client.source != 'shared' or t['name'] != 'map_bind'])
        elif method == 'tools/call':
            name, args = params['name'], params.get('arguments', {})
            if name == 'map_sessions': value = [public_session(s) for s in sessions()]
            elif name == 'map_connection': value = client.status()
            elif name == 'map_bind':
                if not args.get('mapId') and not args.get('session'): raise ValueError('Provide mapId or session')
                value = client.bind(args.get('mapId'), args.get('session'))
            else:
                if not any(t['name'] == name for t in TOOLS): raise ValueError('Unknown tool')
                value = client.rpc(name[len('map_'):], args)
            result = dict(content=[dict(type='text', text=json.dumps(value, ensure_ascii=False))], isError=False)
        else:
            emit(dict(jsonrpc='2.0', id=mid, error=dict(code=-32601, message='Method not found')))
            return
        emit(dict(jsonrpc='2.0', id=mid, result=result))
    except Exception as error:
        if method == 'tools/call': emit(dict(jsonrpc='2.0', id=mid, result=dict(content=[dict(type='text', text=str(error))], isError=True)))
        else: emit(dict(jsonrpc='2.0', id=mid, error=dict(code=-32603, message=str(error))))
slots = threading.BoundedSemaphore(8)
pool = ThreadPoolExecutor(max_workers=4)
def run(message):
    try: handle(message)
    finally: slots.release()
try:
    for line in sys.stdin:
        try:
            message = json.loads(line)
            if message.get('method') == 'tools/call' and message.get('params', {}).get('name') not in ('map_bind', 'map_sessions', 'map_connection'):
                if slots.acquire(False): pool.submit(run, message)
                else: emit(dict(jsonrpc='2.0', id=message.get('id'), error=dict(code=-32000, message='Client request queue full')))
            else: handle(message)
        except ValueError: emit(dict(jsonrpc='2.0', id=None, error=dict(code=-32700, message='Invalid JSON')))
finally:
    client.close()
    pool.shutdown(wait=True)
