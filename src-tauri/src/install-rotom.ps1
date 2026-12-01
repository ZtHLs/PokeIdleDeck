$ErrorActionPreference = 'Stop'
$root = $env:IDLEDECK_ROTOM_DEST
$check = $env:IDLEDECK_ROTOM_CHECK -eq '1'
$current = Join-Path $root 'rotom'
$pending = Join-Path $root 'rotom-pending'
$manifestPath = Join-Path $current 'manifest.json'
$installed = Test-Path -LiteralPath $manifestPath
if ($installed -and -not $check) { exit 0 }
if ($check -and (-not $installed -or (Test-Path -LiteralPath $pending))) { exit 0 }

$id = 'olccbpdjdkbfgondiiaicmlifhbcggmk'
$version = if ($installed) { [Version](Get-Content -Raw -Encoding utf8 $manifestPath | ConvertFrom-Json).version } else { [Version]'0.0.0' }
$query = [uri]::EscapeDataString("id=$id&v=$version&installsource=ondemand&uc")
$browser = if ($env:IDLEDECK_WEBVIEW_VERSION -match '^\d+\.\d+\.\d+\.\d+') { $Matches[0] } else { '131.0.0.0' }
$url = "https://clients2.google.com/service/update2/crx?response=redirect&prodversion=$browser&acceptformat=crx3&x=$query"
$stage = Join-Path $root ([guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($stage) | Out-Null

try {
    $package = Join-Path $stage 'rotom.crx'
    $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 12 -OutFile $package -PassThru
    if ($response.StatusCode -eq 204) { exit 0 }
    $size = (Get-Item -LiteralPath $package).Length
    if ($size -lt 128 -or $size -gt 20MB) { throw 'Tamanho inválido do pacote do Rotom.' }

    Add-Type @"
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;

public static class RotomCrx {
  private static uint Varint(byte[] data, ref int i) {
    uint value = 0;
    for (int shift = 0; shift <= 28 && i < data.Length; shift += 7) {
      byte b = data[i++];
      value |= (uint)(b & 127) << shift;
      if ((b & 128) == 0) return value;
    }
    throw new InvalidDataException("CRX3 varint");
  }

  private static byte[] Slice(byte[] data, int start, int length) {
    if (start < 0 || length < 0 || start > data.Length - length) throw new InvalidDataException("CRX3 bounds");
    var bytes = new byte[length];
    Buffer.BlockCopy(data, start, bytes, 0, length);
    return bytes;
  }

  private static List<KeyValuePair<uint, byte[]>> Fields(byte[] bytes) {
    var fields = new List<KeyValuePair<uint, byte[]>>();
    for (int i = 0; i < bytes.Length;) {
      uint tag = Varint(bytes, ref i);
      if ((tag & 7) == 0) { Varint(bytes, ref i); continue; }
      if ((tag & 7) != 2) throw new InvalidDataException("CRX3 header wire type");
      int length = checked((int)Varint(bytes, ref i));
      fields.Add(new KeyValuePair<uint, byte[]>(tag >> 3, Slice(bytes, i, length)));
      i += length;
    }
    return fields;
  }

  private static byte[] Field(List<KeyValuePair<uint, byte[]>> fields, uint tag) {
    var value = fields.FirstOrDefault(item => item.Key == tag).Value;
    if (value == null) throw new InvalidDataException("CRX3 missing data");
    return value;
  }

  private static byte[] Der(byte[] data, ref int offset, byte expected) {
    if (offset + 2 > data.Length || data[offset++] != expected) throw new InvalidDataException("RSA public key");
    int length = data[offset++];
    if ((length & 128) != 0) {
      int count = length & 127;
      if (count < 1 || count > 4 || offset + count > data.Length) throw new InvalidDataException("RSA DER length");
      length = 0;
      while (count-- > 0) length = checked(length * 256 + data[offset++]);
    }
    var value = Slice(data, offset, length);
    offset += length;
    return value;
  }

  private static byte[] Unsigned(byte[] value) {
    return value.Length > 1 && value[0] == 0 ? Slice(value, 1, value.Length - 1) : value;
  }

  private static RSAParameters Parameters(byte[] publicKey) {
    int i = 0;
    byte[] spki = Der(publicKey, ref i, 0x30);
    i = 0;
    Der(spki, ref i, 0x30);
    byte[] bits = Der(spki, ref i, 0x03);
    if (bits.Length < 2 || bits[0] != 0) throw new InvalidDataException("RSA bit string");
    i = 1;
    byte[] sequence = Der(bits, ref i, 0x30);
    i = 0;
    return new RSAParameters { Modulus = Unsigned(Der(sequence, ref i, 2)),
      Exponent = Unsigned(Der(sequence, ref i, 2)) };
  }

  public static string VerifyAndWriteZip(byte[] crx, string expectedId, string archive) {
    if (crx.Length < 12 || BitConverter.ToUInt32(crx, 0) != 0x34327243 || BitConverter.ToUInt32(crx, 4) != 3)
      throw new InvalidDataException("CRX3 magic");
    int size = checked((int)BitConverter.ToUInt32(crx, 8));
    if (size < 1 || size > 65536) throw new InvalidDataException("CRX3 header size");
    var header = Fields(Slice(crx, 12, size));
    var signedHeader = Field(header, 10000);
    var id = Field(Fields(signedHeader), 1);
    if (id.Length != 16) throw new InvalidDataException("CRX3 extension identity");
    var normalizedId = new String(id.SelectMany(b => new [] {(char)('a' + (b >> 4)), (char)('a' + (b & 15))}).ToArray());
    if (!String.Equals(normalizedId, expectedId, StringComparison.Ordinal)) throw new InvalidDataException("Unexpected extension");
    var zip = Slice(crx, 12 + size, crx.Length - 12 - size);
    var prefix = System.Text.Encoding.ASCII.GetBytes("CRX3 SignedData" + (char)0);
    byte[] signed = prefix.Concat(BitConverter.GetBytes(signedHeader.Length)).Concat(signedHeader).Concat(zip).ToArray();

    using (var sha = SHA256.Create()) {
      foreach (var entry in header.Where(f => f.Key == 2)) {
        var proof = Fields(entry.Value);
        byte[] key = Field(proof, 1);
        if (!sha.ComputeHash(key).Take(16).SequenceEqual(id)) continue;
        byte[] signature = Field(proof, 2);
        using (var rsa = new RSACng()) {
          rsa.ImportParameters(Parameters(key));
          if (!rsa.VerifyData(signed, signature, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1)
              && !rsa.VerifyData(signed, signature, HashAlgorithmName.SHA256, RSASignaturePadding.Pss)) continue;
        }
        File.WriteAllBytes(archive, zip);
        return Convert.ToBase64String(key);
      }
    }
    throw new CryptographicException("Rotom Sniper CRX3 signature invalid");
  }
}
"@

    $archive = Join-Path $stage 'rotom.zip'
    $key = [RotomCrx]::VerifyAndWriteZip([IO.File]::ReadAllBytes($package), $id, $archive)
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $extracted = Join-Path $stage 'package'
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, $extracted)
    $newManifest = Join-Path $extracted 'manifest.json'
    $manifest = Get-Content -LiteralPath $newManifest -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($manifest.manifest_version -ne 3) { throw 'Manifesto do Rotom incompatível.' }
    if ([Version]$manifest.version -le $version) { exit 0 }
    $manifest | Add-Member -NotePropertyName key -NotePropertyValue $key -Force
    [IO.File]::WriteAllText($newManifest,($manifest | ConvertTo-Json -Depth 30),[Text.UTF8Encoding]::new($false))
    $destination = if ($installed) { $pending } else { $current }
    if (-not (Test-Path -LiteralPath $destination)) { [IO.Directory]::Move($extracted, $destination) }
} finally {
    if (Test-Path -LiteralPath $stage) { [IO.Directory]::Delete($stage, $true) }
}
