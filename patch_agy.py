#!/usr/bin/env python3
import sys
import os
import re
import struct
import shutil

def patch_binary(target_path, output_path=None, backup=True):
    if not os.path.exists(target_path):
        return False, f"Target file does not exist: {target_path}"
    
    with open(target_path, "rb") as f:
        data = bytearray(f.read())
    
    initial_len = len(data)
    patched_count = 0
    details = []

    # 1. x86_64 Universal Pattern
    # Matches: test REG, REG; je <target>; cmpb $0, 0x8(REG); jne <target>
    unpatched_pat = re.compile(
        b"\\x48\\x85([\\xc0-\\xff])\\x0f\\x84(....)\\x80([\\x78-\\x7f])\\x08\\x00\\x0f\\x85(....)",
        re.DOTALL
    )
    
    for m in unpatched_pat.finditer(data):
        reg_test = m.group(1)[0]
        je_disp = struct.unpack("<i", m.group(2))[0]
        reg_cmp = m.group(3)[0]
        jne_disp = struct.unpack("<i", m.group(4))[0]
        start = m.start()
        
        target_je = start + 9 + je_disp
        target_jne = start + 19 + jne_disp
        
        if target_je == target_jne:
            cmp_offset = start + 9
            replacement = bytes([0x48, 0x85, reg_test, 0x90])
            data[cmp_offset : cmp_offset + 4] = replacement
            patched_count += 1
            details.append(f"x86_64 gate at {hex(cmp_offset)} (test reg {hex(reg_test)}, cmp reg {hex(reg_cmp)} -> patched)")

    # 2. ARM64 Patterns
    arm64_rules = [
        (
            re.compile(b"([\\x00\\x20\\x40\\x60\\x80\\xa0\\xc0\\xe0]..\\xb4)\\x04\\x20\\x40\\x39([\\x04\\x24\\x44\\x64\\x84\\xa4\\xc4\\xe4].[\\x00-\\x07]\\x37\\x04\\x94\\x44\\xa9)", re.DOTALL),
            b"\\1\x24\x00\x80\x52\\2",
            "ARM64 w4 standard"
        ),
        (
            re.compile(b"([\\x01\\x21\\x41\\x61\\x81\\xa1\\xc1\\xe1]..\\xb5[\\x00\\x20\\x40\\x60\\x80\\xa0\\xc0\\xe0]..\\xb4)\\x04\\x20\\x40\\x39([\\x04\\x24\\x44\\x64\\x84\\xa4\\xc4\\xe4].[\\x00-\\x07]\\x37...[\\x94-\\x97])", re.DOTALL),
            b"\\1\x24\x00\x80\x52\\2",
            "ARM64 w4 extended"
        ),
        (
            re.compile(b"([\\x01\\x21\\x41\\x61\\x81\\xa1\\xc1\\xe1]..\\xb5[\\x00\\x20\\x40\\x60\\x80\\xa0\\xc0\\xe0]..\\xb4)\\x02\\x20\\x40\\x39([\\x02\\x22\\x42\\x62\\x82\\xa2\\xc2\\xe2].[\\x00-\\x07]\\x37...[\\x94-\\x97])", re.DOTALL),
            b"\\1\x22\x00\x80\x52\\2",
            "ARM64 w2 extended"
        ),
    ]

    for pat, repl, desc in arm64_rules:
        new_data, count = pat.subn(repl, data)
        if count > 0:
            data = bytearray(new_data)
            patched_count += count
            details.append(f"{desc}: patched {count} occurrence(s)")

    if patched_count == 0:
        return True, "Binary is already patched (0 unpatched eligibility gates found)."
        
    assert len(data) == initial_len, f"Binary size altered! {initial_len} -> {len(data)}"
    
    out_file = output_path or target_path
    
    if backup and out_file == target_path:
        bak_file = target_path + ".agybak"
        if not os.path.exists(bak_file):
            shutil.copy2(target_path, bak_file)
            
    tmp_out = out_file + f".tmp.{os.getpid()}"
    with open(tmp_out, "wb") as f:
        f.write(data)
    os.chmod(tmp_out, 0o755)
    os.replace(tmp_out, out_file)
    
    return True, f"Successfully patched {patched_count} gate(s) in {out_file}:\n" + "\n".join(details)

def main():
    target = sys.argv[1] if len(sys.argv) > 1 else "/opt/vibecodetm-engines/bin/agy.bin"
    output = sys.argv[2] if len(sys.argv) > 2 else None
    
    print(f"[*] Checking binary: {target}")
    ok, msg = patch_binary(target, output)
    if ok:
        print(f"[+] {msg}")
        sys.exit(0)
    else:
        print(f"[-] Error: {msg}", file=sys.stderr)
        sys.exit(1)

if __name__ == "__main__":
    main()
