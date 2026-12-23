"""Run in memory under python3 -I -c over ssh -T. One JSON request per line."""
import base64
import hashlib
import json
import os
import stat
import sys
import tempfile


def read_file(path, limit):
    if not stat.S_ISREG(os.stat(path).st_mode):
        raise ValueError('只能打开普通文件')
    with open(path, 'rb') as f:
        data = f.read(limit + 1)
    if len(data) > limit:
        raise ValueError('文件过大，最多支持 %d MiB' % (limit >> 20))
    return data


def save(path, request):
    limit = 2 << 20
    data = base64.b64decode(request['data'], validate=True)
    if len(data) > limit:
        raise ValueError('内容超过 2 MiB，无法保存')
    target = os.path.realpath(path)
    info = os.stat(target)
    if not os.access(target, os.W_OK) or not info.st_mode & 0o222:
        raise PermissionError('文件为只读，无法保存')
    if info.st_uid != os.geteuid() or info.st_nlink != 1:
        raise PermissionError('无法安全替换其他用户拥有的文件或硬链接')
    tmp = tempfile.NamedTemporaryFile(dir=os.path.dirname(target), delete=False)
    name = tmp.name
    try:
        with tmp as f:
            f.write(data)
            f.flush()
            os.fchown(f.fileno(), -1, info.st_gid)
            os.fchmod(f.fileno(), info.st_mode & 0o777)
            os.fsync(f.fileno())
        if (os.path.realpath(path) != target or
                hashlib.sha256(read_file(target, limit)).hexdigest() != request['revision']):
            raise ValueError('远端文件已被修改，尚未保存。请保留修改后重新读取')
        os.replace(name, target)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def handle(req):
    path = req['path']
    op = req['op']
    if op == 'root':
        root = os.path.realpath(os.path.expanduser(path or '~'))
        if not os.path.isdir(root):
            raise NotADirectoryError(root)
        with os.scandir(root):
            return root
    if op == 'list':
        with os.scandir(path) as items:
            entries = [{'name': e.name, 'dir': e.is_dir()} for e in items]
        return sorted(entries, key=lambda e: (not e['dir'], e['name'].casefold()))
    if op == 'read':
        return base64.b64encode(read_file(path, req['limit'])).decode('ascii')
    if op == 'upload':
        name = req['name']
        if not name or name in ('.', '..') or '/' in name:
            raise ValueError('文件名无效')
        target = os.path.join(path, name)
        with tempfile.NamedTemporaryFile(dir=path) as tmp:
            tmp.write(base64.b64decode(req['data'], validate=True))
            tmp.flush()
            os.fsync(tmp.fileno())
            # Publish only the complete file and never replace an existing destination.
            os.link(tmp.name, target)
        return None
    if op == 'save':
        return save(path, req)
    raise ValueError('未知操作')


if __name__ == '__main__':
    for line in sys.stdin.buffer:
        try:
            result = {'ok': handle(json.loads(line.decode('utf-8')))}
        except Exception as error:
            result = {'error': str(error)}
        print(json.dumps(result, ensure_ascii=True, separators=(',', ':')), flush=True)
