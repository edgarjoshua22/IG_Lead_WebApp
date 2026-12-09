Add-Type -AssemblyName System.Drawing

function New-IconPng {
    param([int]$size)

    $bmp = New-Object -TypeName System.Drawing.Bitmap -ArgumentList $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear([System.Drawing.Color]::Transparent)

    # rounded-square clip (IG app-icon shape)
    $radius = $size * 0.22
    $d1 = $radius * 2
    $rect = New-Object -TypeName System.Drawing.RectangleF -ArgumentList 0, 0, $size, $size
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc($rect.X, $rect.Y, $d1, $d1, 180, 90)
    $path.AddArc(($rect.Right - $d1), $rect.Y, $d1, $d1, 270, 90)
    $path.AddArc(($rect.Right - $d1), ($rect.Bottom - $d1), $d1, $d1, 0, 90)
    $path.AddArc($rect.X, ($rect.Bottom - $d1), $d1, $d1, 90, 90)
    $path.CloseFigure()
    $g.SetClip($path)

    # IG-style multi-stop gradient background
    $blend = New-Object System.Drawing.Drawing2D.ColorBlend
    $blend.Colors = @(
        [System.Drawing.Color]::FromArgb(255,64,93,230),
        [System.Drawing.Color]::FromArgb(255,131,58,180),
        [System.Drawing.Color]::FromArgb(255,225,48,108),
        [System.Drawing.Color]::FromArgb(255,253,29,29),
        [System.Drawing.Color]::FromArgb(255,247,119,55),
        [System.Drawing.Color]::FromArgb(255,252,175,69)
    )
    $blend.Positions = [float[]]@(0.0, 0.2, 0.45, 0.65, 0.85, 1.0)
    $lg = New-Object -TypeName System.Drawing.Drawing2D.LinearGradientBrush -ArgumentList $rect, ([System.Drawing.Color]::White), ([System.Drawing.Color]::White), 45
    $lg.InterpolationColors = $blend
    $g.FillRectangle($lg, $rect)
    $g.ResetClip()

    # camera body outline (white, rounded square, IG glyph style)
    $penWidth = [Math]::Max(2, $size * 0.045)
    $pen = New-Object -TypeName System.Drawing.Pen -ArgumentList ([System.Drawing.Color]::White), $penWidth
    $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round

    $camMargin = $size * 0.16
    $camX = $camMargin
    $camY = $camMargin
    $camW = $size - (2 * $camMargin)
    $camH = $size - (2 * $camMargin)
    $camRect = New-Object -TypeName System.Drawing.RectangleF -ArgumentList $camX, $camY, $camW, $camH

    $camPath = New-Object System.Drawing.Drawing2D.GraphicsPath
    $cd = $size * 0.14
    $camPath.AddArc($camRect.X, $camRect.Y, $cd, $cd, 180, 90)
    $camPath.AddArc(($camRect.Right - $cd), $camRect.Y, $cd, $cd, 270, 90)
    $camPath.AddArc(($camRect.Right - $cd), ($camRect.Bottom - $cd), $cd, $cd, 0, 90)
    $camPath.AddArc($camRect.X, ($camRect.Bottom - $cd), $cd, $cd, 90, 90)
    $camPath.CloseFigure()
    $g.DrawPath($pen, $camPath)

    # flash dot top-right
    $dotR = $size * 0.035
    $dotX = $camRect.Right - ($dotR * 3.2)
    $dotY = $camRect.Y + ($dotR * 1.4)
    $g.FillEllipse([System.Drawing.Brushes]::White, $dotX, $dotY, ($dotR * 2), ($dotR * 2))

    # fitness touch: barbell across the lens instead of a plain circle
    $cx = $camRect.X + ($camRect.Width / 2)
    $cy = $camRect.Y + ($camRect.Height / 2)
    $barLen = $camRect.Width * 0.5
    $barPen = New-Object -TypeName System.Drawing.Pen -ArgumentList ([System.Drawing.Color]::White), $penWidth
    $barPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $barPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $x1 = $cx - ($barLen / 2)
    $x2 = $cx + ($barLen / 2)
    $g.DrawLine($barPen, $x1, $cy, $x2, $cy)

    # plates on each end (filled white circles) = dumbbell/lens hybrid
    $plateR = $size * 0.085
    $g.FillEllipse([System.Drawing.Brushes]::White, ($x1 - $plateR), ($cy - $plateR), ($plateR * 2), ($plateR * 2))
    $g.FillEllipse([System.Drawing.Brushes]::White, ($x2 - $plateR), ($cy - $plateR), ($plateR * 2), ($plateR * 2))

    # small inner plates for weight-stack look
    $plateR2 = $size * 0.05
    $innerBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255,225,48,108))
    $g.FillEllipse($innerBrush, ($x1 - $plateR2), ($cy - $plateR2), ($plateR2 * 2), ($plateR2 * 2))
    $g.FillEllipse($innerBrush, ($x2 - $plateR2), ($cy - $plateR2), ($plateR2 * 2), ($plateR2 * 2))

    $g.Dispose()
    return $bmp
}

$sizes = @(256)
$pngBytesList = @()
foreach ($s in $sizes) {
    $bmp = New-IconPng -size $s
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $pngBytesList += ,@($s, $ms.ToArray())
    $bmp.Dispose()
}

# write multi-size ICO (PNG-embedded entries, Vista+ format)
$outPath = "D:\CRM_LeadIG_Engine\_tools\launcher\assets\ig-fitness.ico"
New-Item -ItemType Directory -Force -Path "D:\CRM_LeadIG_Engine\_tools\launcher\assets" | Out-Null
$fs = [System.IO.File]::Open($outPath, [System.IO.FileMode]::Create)
$bw = New-Object System.IO.BinaryWriter($fs)

$count = $pngBytesList.Count
$bw.Write([UInt16]0)      # reserved
$bw.Write([UInt16]1)      # type = icon
$bw.Write([UInt16]$count) # image count

$offset = 6 + (16 * $count)
foreach ($entry in $pngBytesList) {
    $s = $entry[0]; $bytes = $entry[1]
    $wh = if ($s -ge 256) { 0 } else { $s }
    $bw.Write([Byte]$wh)        # width
    $bw.Write([Byte]$wh)        # height
    $bw.Write([Byte]0)          # color palette
    $bw.Write([Byte]0)          # reserved
    $bw.Write([UInt16]1)        # color planes
    $bw.Write([UInt16]32)       # bits per pixel
    $bw.Write([UInt32]$bytes.Length)
    $bw.Write([UInt32]$offset)
    $offset += $bytes.Length
}
foreach ($entry in $pngBytesList) {
    $bw.Write($entry[1])
}
$bw.Flush()
$bw.Close()
$fs.Close()

Write-Output "wrote $outPath"
