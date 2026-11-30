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
                child = process([str(HELPERS/'relay.py'),name,name,'map-'+name])
                self.assertTrue(json.loads(child.stdout.readline())['ready'])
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
