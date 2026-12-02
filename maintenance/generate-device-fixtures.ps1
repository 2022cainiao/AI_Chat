param([switch]$Boundary)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

function New-SmokeImage {
    $bitmap = [System.Drawing.Bitmap]::new(320, 240)
    try {
        $stream = [System.IO.MemoryStream]::new()
        try {
            $drawing = [System.Drawing.Graphics]::FromImage($bitmap)
            try {
                $drawing.Clear([System.Drawing.Color]::White)
                $drawing.FillRectangle([System.Drawing.Brushes]::RoyalBlue, 24, 30, 126, 180)
                $drawing.FillEllipse([System.Drawing.Brushes]::DarkOrange, 166, 52, 130, 130)
            } finally {
                $drawing.Dispose()
            }
            $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Jpeg)
            return [System.Convert]::ToBase64String($stream.ToArray())
        } finally {
            $stream.Dispose()
        }
    } finally {
        $bitmap.Dispose()
    }
}

function Save-BoundaryImage([string]$Path) {
    $format = [System.Drawing.Imaging.PixelFormat]::Format24bppRgb
    $bitmap = [System.Drawing.Bitmap]::new(768, 768, $format)
    try {
        $bounds = [System.Drawing.Rectangle]::new(0, 0, 768, 768)
        $pixels = $bitmap.LockBits($bounds, [System.Drawing.Imaging.ImageLockMode]::WriteOnly, $format)
        try {
            $colors = [byte[]]::new($pixels.Stride * $pixels.Height)
            [System.Random]::new(742).NextBytes($colors)
            [System.Runtime.InteropServices.Marshal]::Copy($colors, 0, $pixels.Scan0, $colors.Length)
        } finally {
            $bitmap.UnlockBits($pixels)
        }
        $bitmap.Save($Path, [System.Drawing.Imaging.ImageFormat]::Jpeg)
    } finally {
        $bitmap.Dispose()
    }
}

$bootstrap = @'
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const result = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  module._compile(result.outputText, filename);
};
require(path.resolve('maintenance/generate-device-fixtures.ts'));
'@

Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    if ($Boundary) {
        $fixtureDir = Join-Path $PSScriptRoot 'device-fixtures'
        [void][System.IO.Directory]::CreateDirectory($fixtureDir)
        $imagePath = Join-Path $fixtureDir ([System.Guid]::NewGuid().ToString() + '.jpg')
        try {
            Save-BoundaryImage $imagePath
            $bootstrap | node - $imagePath boundary
        } finally {
            [System.IO.File]::Delete($imagePath)
        }
    } else {
        $bootstrap | node - (New-SmokeImage)
    }
    if ($LASTEXITCODE -ne 0) { throw "Fixture generation failed (exit $LASTEXITCODE)." }
} finally {
    Pop-Location
}
