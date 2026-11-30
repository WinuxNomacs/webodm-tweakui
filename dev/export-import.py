"""Creates a "Live check export" project with two tasks imported from one orthophoto zip (a zip holding
odm_orthophoto/odm_orthophoto.tif), for the live-check skill on 3.3.2, which has no tasks; prints the project's and
the tasks' ids. Delete the project afterwards, and the imports' tmp*.upload files in the webapp's media/tmp.

    python3 dev/export-import.py BASE USER PASSWORD ZIP
"""
import http.cookiejar
import json
import sys
import urllib.parse
import urllib.request
import uuid
base, user, password, zpath = sys.argv[1:5]
jar = http.cookiejar.CookieJar()
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
def csrf(): return next((c.value for c in jar if c.name == "csrftoken"), "")
def call(method, url, data=None, files=None, form=None):
    headers = {"X-CSRFToken": csrf(), "Referer": base + "/"}
    body = None
    if files:
        b = uuid.uuid4().hex
        parts = []
        for k, v in (form or {}).items():
            parts.append(("--%s\r\nContent-Disposition: form-data; name=\"%s\"\r\n\r\n%s\r\n" % (b, k, v)).encode())
        for k, (name, content) in files.items():
            parts.append(("--%s\r\nContent-Disposition: form-data; name=\"%s\"; filename=\"%s\"\r\nContent-Type: application/zip\r\n\r\n" % (b, k, name)).encode() + content + b"\r\n")
        parts.append(("--%s--\r\n" % b).encode())
        body = b"".join(parts)
        headers["Content-Type"] = "multipart/form-data; boundary=" + b
    elif form is not None:
        body = urllib.parse.urlencode(form).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    elif data is not None:
        body = json.dumps(data).encode()
        headers["Content-Type"] = "application/json"
    r = op.open(urllib.request.Request(base + url, body, headers, method=method))
    t = r.read()
    try: return json.loads(t)
    except ValueError: return t
op.open(base + "/login/")
call("POST", "/login/", form={"username": user, "password": password, "csrfmiddlewaretoken": csrf()})
p = call("POST", "/api/projects/", {"name": "Live check export"})
with open(zpath, "rb") as f:
    content = f.read()
ids = []
for name in ("Live check A", "Live check B"):
    t = call("POST", "/api/projects/%s/tasks/import" % p["id"], files={"file": ("ortho.zip", content)}, form={"name": name})
    ids.append(t["id"])
print(p["id"], *ids)
