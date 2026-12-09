import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from contextlib import ExitStack

HELPERS = Path(__file__).resolve().parents[1] / 'helpers'

# Queue a real client before returning from the accept thread startup.
# Its callback must be ordered after the host readiness frame.
QUEUE_CLIENT_ON_START = """
import json
import runpy
import socket
import sys
import threading
from pathlib import Path

old_stdout = sys.stdout
opened = threading.Event()

class Output:
    def write(self, value):
        result = old_stdout.write(value)
        if '"clientOpen"' in value:
            opened.set()
        return result

    def flush(self):
        old_stdout.flush()

sys.stdout = Output()
start = threading.Thread.start

def start_with_client(thread):
    if getattr(thread._target, '__name__', '') != 'accept':
        return start(thread)
    record = Path.home() / '.local/share/workspace-map/sessions/three.json'
    relay_socket = json.loads(record.read_text())['socket']
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.connect(relay_socket)
        start(thread)
        if not opened.wait(3):
            raise RuntimeError('Queued client never reached the relay')

threading.Thread.start = start_with_client
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name='__main__')
"""

class SharedHostTest(unittest.TestCase):
    def test_clients_share_one_host_and_survive_its_exit(self):
        with tempfile.TemporaryDirectory() as home, ExitStack() as cleanup:
            env = dict(os.environ, HOME=home)
            def process(args):
                child = subprocess.Popen([sys.executable, '-u']+args, env=env,
                                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
                def stop():
                    if child.poll() is None:
                        child.stdin.close()
                        try: child.wait(4)
                        except subprocess.TimeoutExpired: child.kill(); child.wait()
                    child.stdout.close()
                cleanup.callback(stop)
                return child

            def host(name):
                command = [str(HELPERS/'relay.py'), name, name, 'map-'+name]
                if name == 'three':
                    command = ['-c', QUEUE_CLIENT_ON_START] + command
                child = process(command)
                first_frame = json.loads(child.stdout.readline())
                self.assertTrue(first_frame.get('ready'), first_frame)
                received = []
                def serve():
                    for line in child.stdout:
                        m = json.loads(line)
                        if 'method' not in m: continue
                        method=m['method']
                        received.append(method)
                        if method == 'mkdir':
                            child.stdin.close()  # Disconnect after accepting a mutation
                            return
                        reply=dict(id=m['id'],result={'host':name})
                        child.stdin.write(json.dumps(reply)+'\n'); child.stdin.flush()
                thread=threading.Thread(target=serve,daemon=True);thread.start()
                return child,received

            def call(client,tool):
                client.stdin.write(json.dumps(dict(id=1,method='tools/call',params=dict(name='map_'+tool,arguments={})))+'\n')
                client.stdin.flush()
                return json.loads(json.loads(client.stdout.readline())['result']['content'][0]['text'])

            a,first=host('one')
            b,second=host('two')
            clients=[process([str(HELPERS/'mcp.py'),'--shared']) for _ in range(2)]
            for client in clients: self.assertEqual(call(client,'endpoints')['host'],'one')
            receipt=call(clients[0],'mkdir')
            self.assertEqual(receipt['code'],'RECEIPT_PENDING')
            self.assertTrue(receipt['operationId'])
            a.wait(5)
            for client in clients: self.assertEqual(call(client,'endpoints')['host'],'two')
            self.assertNotIn('mkdir',second)
            b.stdin.close(); b.wait(5)
            self.assertEqual(call(clients[0],'endpoints')['code'],'NO_VSCODE_WINDOW')
            host('three')
            self.assertEqual(call(clients[0],'endpoints')['host'],'three')

if __name__=='__main__': unittest.main()
