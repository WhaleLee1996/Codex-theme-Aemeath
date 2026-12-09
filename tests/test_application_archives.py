import unittest,sys,json,struct,tempfile,hashlib
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from stage_runtime import ApplicationArchives, Asar, ROOT
from packaging_integrity import integrity_resources, integrity_resource, packaged_executable, asar_header_digest

def asar(path, files):
    tree={'files':{}};body=b''
    for name,data in files.items():
        n=tree;parts=name.split('/')
        for p in parts[:-1]:n=n['files'].setdefault(p,{'files':{}})
        n['files'][parts[-1]]={'offset':str(len(body)),'size':len(data)};body+=data
    raw=json.dumps(tree,separators=(',',':')).encode();pad=(-len(raw))%4
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_bytes(struct.pack('<4I',4,len(raw)+pad+8,len(raw)+pad+4,len(raw))+raw+bytes(pad)+body)

def pe(records):
    raw=json.dumps(records,separators=(',',':')).encode();data=bytearray(0xa00);data[:2]=b'MZ'
    struct.pack_into('<I',data,0x3c,0x80);data[0x80:0x84]=b'PE\0\0'
    struct.pack_into('<H',data,0x86,1);struct.pack_into('<H',data,0x94,224)
    optional=0x98;struct.pack_into('<H',data,optional,0x10b)
    struct.pack_into('<II',data,optional+112,0x1000,0x800)
    struct.pack_into('<IIII',data,optional+224+8,0x800,0x1000,0x800,0x200)
    base=0x200
    for offset,labels in [(0,(1,0)),(32,(1,0)),(64,(0,1))]:struct.pack_into('<HH',data,base+offset+12,*labels)
    struct.pack_into('<II',data,base+16,0x80000100,0x80000020)
    struct.pack_into('<II',data,base+48,0x80000140,0x80000040)
    struct.pack_into('<II',data,base+80,1033,96)
    struct.pack_into('<IIII',data,base+96,0x1200,len(raw),0,0)
    for offset,name in [(256,'Integrity'),(320,'ElectronAsar')]:
        struct.pack_into('<H',data,base+offset,len(name));encoded=name.encode('utf-16-le');data[base+offset+2:base+offset+2+len(encoded)]=encoded
    data[base+512:base+512+len(raw)]=raw
    return bytes(data)
def record(name,digest):return {'file':name,'alg':'SHA256','value':digest}

class ArchiveTests(unittest.TestCase):
    def setUp(self):
        parent=ROOT/'.test-tmp';parent.mkdir(exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(prefix='archive-test-',dir=parent);self.base=Path(self.temp.name)
        self.addCleanup(self.temp.cleanup)
    def scene(self,split):
        app=self.base/'original';main={'package.json':b'{"version":"test"}','.vite/build/preload.js':b'native preload'};web={'webview/index.html':b'<html>CSP</html>','webview/native.js':b'untouched'}
        asar(app/'resources/app.asar',main if split else {**main,**web})
        if split:asar(app/'resources/webview.asar',web)
        target=self.base/'local';(target/'resources').mkdir(parents=True)
        return app,target
    def check_routing(self,split):
        app,target=self.scene(split);sources=ApplicationArchives(app);before={n:a.path.read_bytes() for n,a in sources.archives.items()}
        replacements={'.vite/build/preload.js':b'native plus bridge','webview/index.html':b'<html>CSP theme</html>','webview/aemeath-wish/runtime.mjs':b'theme'}
        sources.rewrite(target,replacements);result=ApplicationArchives(target)
        for name,value in replacements.items():self.assertEqual(result.read(name),value)
        self.assertEqual(result.read('webview/native.js'),b'untouched')
        self.assertEqual({n:a.path.read_bytes() for n,a in sources.archives.items()},before)
        if split:
            with self.assertRaises(KeyError):Asar(target/'resources/app.asar').read('webview/index.html')
            with self.assertRaises(KeyError):Asar(target/'resources/webview.asar').read('.vite/build/preload.js')
        self.assertEqual(set(result.archives),set(sources.archives))
    def test_monolithic_native_layout(self):self.check_routing(False)
    def test_split_native_layout_routes_each_replacement(self):self.check_routing(True)
    def test_split_reader_never_falls_back_to_stale_main_copy(self):
        app,target=self.scene(True);asar(app/'resources/app.asar',{'webview/missing.js':b'stale'})
        with self.assertRaises(KeyError):ApplicationArchives(app).read('webview/missing.js')
    def test_refuses_rewriting_original_archive(self):
        app,_=self.scene(True)
        with self.assertRaises(ValueError):ApplicationArchives(app).rewrite(app,{'webview/index.html':b'changed'})
    def test_refuses_path_escape(self):
        app,target=self.scene(True);source=ApplicationArchives(app)
        for name in ['../x','webview/../../x','/absolute','webview\\x']:
            with self.subTest(name=name),self.assertRaises(ValueError):source.rewrite(target,{name:b'x'})
    def test_archive_header_digest_tracks_actual_rewrite(self):
        app,target=self.scene(True);ApplicationArchives(app).rewrite(target,{'webview/index.html':b'new index'})
        self.assertNotEqual(asar_header_digest(app/'resources/webview.asar'),asar_header_digest(target/'resources/webview.asar'))

class IntegrityTests(unittest.TestCase):
    def test_legacy_single_record(self):
        original=pe([record('resources\\app.asar','a'*64)]);updated,report=packaged_executable(original,'a'*64,'b'*64)
        self.assertEqual(integrity_resource(updated)['digest'],'b'*64)
        self.assertTrue(report['onlyPackagingDigestChanged'])
    def test_two_records_change_only_the_two_digest_ranges(self):
        original=pe([record('resources\\app.asar','a'*64),record('resources\\webview.asar','b'*64)])
        updated=original;allowed=set()
        for name,old,new in [('resources/app.asar','a'*64,'c'*64),('resources/webview.asar','b'*64,'d'*64)]:
            offset=integrity_resource(original,name)['offset'];allowed.update(range(offset,offset+64))
            updated,_=packaged_executable(updated,old,new,name)
        self.assertEqual(set(integrity_resources(updated)),{'resources/app.asar','resources/webview.asar'})
        changed={i for i,(a,b) in enumerate(zip(original,updated)) if a!=b}
        self.assertEqual(changed,allowed);self.assertEqual(len(updated),len(original))
    def test_mismatched_source_digest_is_blocked(self):
        with self.assertRaises(ValueError):packaged_executable(pe([record('resources/app.asar','a'*64)]),'b'*64,'c'*64)
    def test_missing_second_record_is_blocked(self):
        with self.assertRaises(ValueError):packaged_executable(pe([record('resources/app.asar','a'*64)]),'a'*64,'c'*64,'resources/webview.asar')
    def test_duplicate_or_unknown_record_is_blocked(self):
        for records in [[record('resources/app.asar','a'*64),record('resources/app.asar','b'*64)],[record('resources/unknown.asar','a'*64)]]:
            with self.subTest(records=records),self.assertRaises(ValueError):integrity_resources(pe(records))
    def test_invalid_digest_is_blocked(self):
        with self.assertRaises(ValueError):integrity_resources(pe([record('resources/app.asar','z'*64)]))

if __name__=='__main__':unittest.main()
