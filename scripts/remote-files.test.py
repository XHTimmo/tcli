"""Run on Linux with python3 scripts/remote-files.test.py."""
import base64
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class RemoteFiles(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.path = self.root / "中文 ' $文件.txt"
        self.data = b'\xef\xbb\xbfline\r\n'
        self.path.write_bytes(self.data)
        script = Path(__file__).resolve().parents[1] / 'src-tauri/src/remote.py'
        self.worker = subprocess.Popen([sys.executable, '-I', '-u', '-c', script.read_text()],
                                       stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self.addCleanup(self.worker.__exit__, None, None, None)

    def request(self, op, path, **args):
        request = dict(op=op, path=str(path), **args)
        self.worker.stdin.write(json.dumps(request).encode() + b'\n')
        self.worker.stdin.flush()
        return json.loads(self.worker.stdout.readline())

    def save(self, path):
        return self.request('save', path, revision=hashlib.sha256(self.data).hexdigest(),
                            data=base64.b64encode(b'changed').decode())

    def test_tree_and_limits(self):
        (self.root / 'sub').mkdir()
        self.assertEqual(self.request('root', self.root)['ok'], str(self.root))
        self.assertEqual(self.request('list', self.root)['ok'], [
            {'name': 'sub', 'dir': True}, {'name': self.path.name, 'dir': False}])
        self.assertIn('error', self.request('read', self.path, limit=2))
        self.assertIn('error', self.request('read', self.root, limit=100))
        data = self.request('read', self.path, limit=100)['ok']
        self.assertEqual(base64.b64decode(data), self.data)

    def test_symlink_and_permissions(self):
        link = self.root / 'link'
        link.symlink_to(self.path)
        self.path.chmod(0o750)
        self.assertEqual(self.save(link), {'ok': None})
        self.assertTrue(link.is_symlink())
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o750)
        self.assertEqual(self.path.read_bytes(), b'changed')

    def test_upload_does_not_clobber(self):
        payload = dict(name='new.bin', data=base64.b64encode(b'\x00data').decode())
        self.assertEqual(self.request('upload', self.root, **payload), {'ok': None})
        payload['data'] = ''
        self.assertIn('error', self.request('upload', self.root, **payload))
        self.assertEqual((self.root / 'new.bin').read_bytes(), b'\x00data')
        payload['name'] = '../invalid'
        self.assertIn('error', self.request('upload', self.root, **payload))

    def test_conflict_and_readonly(self):
        self.path.chmod(0o444)
        self.assertIn('error', self.save(self.path))
        self.path.chmod(0o600)
        self.path.write_bytes(b'external edit')
        self.assertIn('error', self.save(self.path))
        self.assertEqual(self.path.read_bytes(), b'external edit')
        self.assertEqual(list(self.root.iterdir()), [self.path])


if __name__ == '__main__':
    unittest.main()
