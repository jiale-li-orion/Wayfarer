"""MCP agents attach to an independent Host and read the original receipt.

Runs a real Host, a real relay inside it, and real `mcp.py` clients over stdio.
Nothing here fakes the transport: the point of the test is that closing every
client, and even restarting the Host, still answers by `operationId`.
"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
HOST = ROOT / 'src' / 'host' / 'main.ts'
ENDPOINT = ROOT / 'helpers' / 'endpoint.py'
MCP = ROOT / 'helpers' / 'mcp.py'


class Host:
    def __init__(self, storage, map_id, root, home, endpoints):
        self.storage, self.map_id = storage, map_id
        self.process = subprocess.Popen(
            ['node', '--import', 'tsx', str(HOST),
             '--storage', str(storage), '--map-id', map_id,
             '--global-storage', str(Path(storage).parent),
             '--helper', str(ENDPOINT),
             '--endpoints', json.dumps(endpoints),
             '--roots', json.dumps([{'endpoint': endpoints[0]['id'], 'path': str(root)}]),
             '--start-mcp', '--idle-ms', '0'],
            cwd=str(ROOT), env=dict(os.environ, HOME=str(home)),
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=True)
        deadline = time.time() + 60
        while time.time() < deadline:
            line = self.process.stdout.readline()
            if not line:
                break
            frame = json.loads(line)
            if frame.get('ready'):
                return
            if frame.get('error') or frame.get('conflict'):
                raise RuntimeError('Host refused to start: %s' % frame)
        raise RuntimeError('Host never became ready')

    def stop(self):
        if self.process.poll() is None:
            self.process.send_signal(signal.SIGTERM)
            try:
                self.process.wait(20)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        self.process.stdout.close()
        self.process.stderr.close()


class Agent:
    """One `mcp.py` process speaking JSON-RPC on stdio."""

    def __init__(self, cwd, home):
        self.process = subprocess.Popen(
            [sys.executable, '-u', str(MCP), '--project'], cwd=str(cwd),
            env=dict(os.environ, HOME=str(home)),
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self.counter = 0
        self.initialize()

    def _send(self, message):
        self.process.stdin.write(json.dumps(message) + '\n')
        self.process.stdin.flush()

    def _read(self, wanted):
        while True:
            line = self.process.stdout.readline()
            if not line:
                raise RuntimeError('MCP client exited')
            frame = json.loads(line)
            if frame.get('id') == wanted:
                return frame

    def request(self, method, params):
        self.counter += 1
        self._send(dict(jsonrpc='2.0', id=self.counter, method=method, params=params))
        return self._read(self.counter)

    def initialize(self):
        self.request('initialize', dict(protocolVersion='2025-06-18', capabilities={},
                                        clientInfo=dict(name='test', version='1')))
        self._send(dict(jsonrpc='2.0', method='notifications/initialized'))

    def call(self, name, arguments=None):
        frame = self.request('tools/call', dict(name=name, arguments=arguments or {}))
        result = frame['result']
        text = result['content'][0]['text']
        return json.loads(text) if not result.get('isError') else {'error': text}

    def wait_connected(self, deadline=30):
        end = time.time() + deadline
        status = {}
        while time.time() < end:
            status = self.call('map_connection')
            if status.get('state') == 'connected':
                return status
            time.sleep(0.2)
        raise AssertionError('MCP client never connected: %s' % status)

    def close(self):
        if self.process.poll() is None:
            self.process.stdin.close()
            try:
                self.process.wait(10)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        self.process.stdout.close()


def sha256(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        for block in iter(lambda: stream.read(1 << 20), b''):
            digest.update(block)
    return digest.hexdigest()


class AgentHostTest(unittest.TestCase):
    def test_agents_query_the_same_receipt_after_the_host_restarts(self):
        home = tempfile.mkdtemp(prefix='wayfarer-mcp-home-')
        work = tempfile.mkdtemp(prefix='wayfarer-mcp-work-')
        storage = os.path.join(work, 'state')
        source, target = os.path.join(work, 'source'), os.path.join(work, 'target')
        os.makedirs(source)
        os.makedirs(target)
        payload = os.path.join(source, 'payload.bin')
        with open(payload, 'wb') as stream:
            stream.write(os.urandom(2 << 20))
        endpoints = [{'id': 'local', 'kind': 'local', 'root': source, 'name': 'Local'}]
        agent = host = None
        try:
            host = Host(storage, 'mcp-map', source, home, endpoints)
            agent = Agent(source, home)
            status = agent.wait_connected()
            self.assertEqual(status['mapId'], 'mcp-map')

            refused = agent.call('map_delete', dict(
                operationId='delete-not-supported-by-preview',
                refs=[{'endpoint': 'local', 'path': payload}]))
            self.assertIn('独立 Host 尚未开放此操作', refused['error'])
            self.assertTrue(os.path.isfile(payload))

            receipt = agent.call('map_transfer', dict(
                operationId='op-mcp-1',
                sources=[{'endpoint': 'local', 'path': payload}],
                target={'endpoint': 'local', 'path': target},
                mode='copy', conflict='overwrite'))
            self.assertTrue(receipt.get('id'), receipt)
            job_id = receipt['id']

            # The first agent leaves; the Host keeps working.
            agent.close()
            agent = None

            second = Agent(source, home)
            try:
                second.wait_connected()
                same = second.call('map_operation', dict(operationId='op-mcp-1'))
                self.assertEqual(same['id'], job_id)
            finally:
                second.close()

            host.stop()
            host = None
            self.assertFalse(os.path.exists(os.path.join(storage, 'host.json')))

            # A restarted Host still answers with the durable receipt.
            host = Host(storage, 'mcp-map', source, home, endpoints)
            third = Agent(source, home)
            try:
                third.wait_connected()
                replayed = third.call('map_operation', dict(operationId='op-mcp-1'))
                self.assertEqual(replayed['id'], job_id)
                end = time.time() + 60
                job = {}
                while time.time() < end:
                    job = third.call('map_job', dict(id=job_id))
                    if job.get('state') in ('completed', 'failed', 'cancelled'):
                        break
                    time.sleep(0.2)
                self.assertEqual(job.get('state'), 'completed', job)
            finally:
                third.close()

            copied = os.path.join(target, 'payload.bin')
            self.assertTrue(os.path.exists(copied))
            self.assertEqual(sha256(copied), sha256(payload))
            self.assertTrue(os.path.exists(payload))
        finally:
            if agent:
                agent.close()
            if host:
                host.stop()
            shutil.rmtree(work, ignore_errors=True)
            shutil.rmtree(home, ignore_errors=True)


if __name__ == '__main__':
    unittest.main()
