set -euo pipefail
[[ $(./app --version) == "$1" ]]
for scene in start end filtered middle accept path; do
    timeout 90 xvfb-run -a ./app --fixture fixture.json --scene session \
        --script "/assets/$scene.json" --frames 42 --tree "$scene-tree.json" >"$scene.log" 2>&1 ||
        { tail -10 "$scene.log"; exit 1; }
done
python3 - <<'PY'
import json
from pathlib import Path
for scene, expected, opened in [
    ('start','/',True),('end','check /',True),('filtered','check /rev',True),
    ('middle','check /rev now',True),('accept','check /review now',False),
    ('path','check https://',False)
]:
    elements = json.loads(Path(scene+'-tree.json').read_text())['elements']
    draft = next(e.get('text') for e in elements if e.get('key') == 'prompt')
    menu = any(e.get('key') == 'commands-list' for e in elements)
    review = any(e.get('text') == '/review' for e in elements)
    if draft != expected or menu != opened or (opened and not review):
        raise SystemExit(f'Failed desktop check: {scene}')
    print(f'Passed: {scene}')
PY
