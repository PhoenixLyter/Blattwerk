import os, sys, stat, pycdlib
src, out, vol = sys.argv[1], sys.argv[2], sys.argv[3]
iso = pycdlib.PyCdlib(); iso.new(interchange_level=4, rock_ridge='1.09', vol_ident=vol)
n = [0]
def nm(pfx): n[0] += 1; return '%s%07d' % (pfx, n[0])
def walk(real, isodir):
    for name in sorted(os.listdir(real)):
        p = os.path.join(real, name); st = os.lstat(p)
        if stat.S_ISLNK(st.st_mode):
            iso.add_symlink(symlink_path=isodir + '/' + nm('L'), rr_symlink_name=name, rr_path=os.readlink(p))
        elif stat.S_ISDIR(st.st_mode):
            d = isodir + '/' + nm('D'); iso.add_directory(iso_path=d, rr_name=name, file_mode=0o040755); walk(p, d)
        else:
            mode = 0o100755 if st.st_mode & 0o111 else 0o100644
            iso.add_file(p, iso_path=isodir + '/' + nm('F'), rr_name=name, file_mode=mode)
walk(src, '')
iso.add_symlink(symlink_path='/' + nm('L'), rr_symlink_name='Applications', rr_path='/Applications')
iso.write(out); iso.close()
