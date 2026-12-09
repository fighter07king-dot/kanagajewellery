import { execFile, spawn } from 'child_process';
import { promises as fs } from 'fs';
import { connect } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { randomBytes } from 'crypto';

/**
 * Sends printer commands (ZPL / TSPL) straight to the tag printer – no driver settings, no PDF scaling.
 *  - Windows printer: a printer installed on the server computer (USB, or shared from another computer as \\PC\Printer).
 *    Uses the Windows print spooler in RAW mode through PowerShell, which every Windows 10/11 PC has.
 *  - Network printer: an IP address, port 9100.
 *  - On Linux / macOS servers a "Windows printer" name is a CUPS queue (lp -o raw).
 */
export interface PrinterTarget { connection: 'windows' | 'network'; printerName?: string; host?: string; port?: number }
export interface PrinterInfo { name: string; driver?: string; port?: string; shared?: boolean; isDefault?: boolean; offline?: boolean }

const RAW_PRINT_PS = String.raw`
$ErrorActionPreference = 'Stop'
$src = @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class KanagaRawPrint {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }
  [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool OpenPrinter(string name, out IntPtr handle, IntPtr defaults);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool ClosePrinter(IntPtr handle);
  [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern int StartDocPrinter(IntPtr handle, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFO info);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool EndDocPrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool StartPagePrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool EndPagePrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool WritePrinter(IntPtr handle, byte[] data, int count, out int written);
  public static int Send(string printer, byte[] data, string docName) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error(), "Printer '" + printer + "' was not found on the server computer");
    try {
      DOCINFO di = new DOCINFO(); di.pDocName = docName; di.pDataType = "RAW";
      int job = StartDocPrinter(h, 1, di);
      if (job == 0) throw new Win32Exception(Marshal.GetLastWin32Error(), "The printer did not accept the job");
      try {
        if (!StartPagePrinter(h)) throw new Win32Exception(Marshal.GetLastWin32Error(), "The printer did not start the page");
        int written;
        if (!WritePrinter(h, data, data.Length, out written) || written != data.Length) throw new Win32Exception(Marshal.GetLastWin32Error(), "Could not send the tags to the printer");
        EndPagePrinter(h);
      } finally { EndDocPrinter(h); }
      return job;
    } finally { ClosePrinter(h); }
  }
}
'@
Add-Type -TypeDefinition $src -Language CSharp
$bytes = [System.IO.File]::ReadAllBytes($env:KJ_PRINT_FILE)
$job = [KanagaRawPrint]::Send($env:KJ_PRINTER, $bytes, $env:KJ_DOC_NAME)
Write-Output "OK $job $($bytes.Length)"
`;

const LIST_PS = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$p = @(Get-WmiObject -Class Win32_Printer | Select-Object Name, DriverName, PortName, Shared, ShareName, Default, WorkOffline)
ConvertTo-Json -InputObject $p -Compress
`;

const encoded = (script: string) => Buffer.from(script, 'utf16le').toString('base64');

function powershell(script: string, env: Record<string, string>, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded(script)], {
      env: { ...process.env, ...env }, windowsHide: true,
    });
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('The printer did not answer in time. Is it switched on and connected?')); }, timeoutMs);
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (err += d.toString()));
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(`Could not start Windows PowerShell: ${e.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve(out.trim());
      const msg = (err.match(/Exception[^:]*:\s*"?([^"\r\n]+)/)?.[1] || err.split(/\r?\n/).find((l) => l.trim()) || `PowerShell exit code ${code}`).trim();
      reject(new Error(msg.replace(/^.*?: /, '')));
    });
  });
}

function run(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs }, (e, stdout, stderr) => {
      if (e) return reject(new Error((stderr || e.message).toString().trim()));
      resolve(stdout.toString());
    });
  });
}

function sendTcp(host: string, port: number, data: Buffer, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const sock = connect({ host, port });
    let done = false;
    const finish = (e?: Error) => { if (done) return; done = true; clearTimeout(timer); sock.destroy(); e ? reject(e) : resolve(); };
    const timer = setTimeout(() => finish(new Error(`The printer at ${host}:${port} did not answer. Check the IP address and that it is switched on.`)), timeoutMs);
    sock.on('connect', () => sock.end(data, () => setTimeout(() => finish(), 150)));
    sock.on('error', (e: NodeJS.ErrnoException) => finish(new Error(e.code === 'ECONNREFUSED' ? `The printer at ${host}:${port} refused the connection.` : `Printer ${host}:${port}: ${e.message}`)));
  });
}

/** Sends the bytes to the printer. Resolves when the printer (or the Windows spooler) has accepted them. */
export async function sendRaw(t: PrinterTarget, data: Buffer, docName = 'Kanaga tags'): Promise<void> {
  if (t.connection === 'network') {
    if (!t.host) throw new Error('Enter the printer’s IP address in Tag printer settings.');
    return sendTcp(t.host, t.port || 9100, data, 15000);
  }
  const name = (t.printerName || '').trim();
  if (!name) throw new Error('Choose the printer in Tag printer settings.');
  const file = join(tmpdir(), `kanaga-tags-${randomBytes(6).toString('hex')}.prn`);
  await fs.writeFile(file, data);
  try {
    if (process.platform === 'win32') {
      await powershell(RAW_PRINT_PS, { KJ_PRINTER: name, KJ_PRINT_FILE: file, KJ_DOC_NAME: docName.replace(/[\x00-\x1f]/g, ' ').slice(0, 60) }, 30000);
    } else {
      await run('lp', ['-d', name, '-o', 'raw', '-t', docName.slice(0, 60), file], 20000);
    }
  } finally {
    fs.unlink(file).catch(() => undefined);
  }
}

/** Printers installed on the server computer. */
export async function listPrinters(): Promise<PrinterInfo[]> {
  if (process.platform === 'win32') {
    const out = await powershell(LIST_PS, {}, 20000);
    const rows = out ? (JSON.parse(out) as any[]) : [];
    return rows.map((p) => ({ name: p.Name, driver: p.DriverName, port: p.PortName, shared: !!p.Shared, isDefault: !!p.Default, offline: !!p.WorkOffline }));
  }
  try {
    const out = await run('lpstat', ['-e'], 8000);
    return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((name) => ({ name }));
  } catch {
    return [];
  }
}
