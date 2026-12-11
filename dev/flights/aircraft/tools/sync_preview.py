import json, re, sys
# inlines aircraft.json and liveries.json into preview.html (between the /*AIRCRAFT*/ and /*LIVERIES*/ markers)
d = sys.argv[1]
s = open(d + '/preview.html').read()
for name, var, f in (('AIRCRAFT', 'AIRCRAFT', 'aircraft.json'), ('LIVERIES', 'LIVERIES', 'liveries.json')):
    js = json.dumps(json.load(open(d + '/' + f)), ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/')
    s = re.sub(r'/\*%s\*/.*?/\*/%s\*/' % (name, name), lambda m: '/*%s*/window.%s = %s;/*/%s*/' % (name, var, js, name), s, flags=re.S)
open(d + '/preview.html', 'w').write(s)
