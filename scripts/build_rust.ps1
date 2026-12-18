# Builds the Rust Simulated Annealing solver for AWS Graviton (ARM64) `provided.al2023`.
# Prerequisites: rustup, zig (`winget install zig.zig`), cargo-lambda (`cargo install cargo-lambda`)

$ErrorActionPreference = "Stop"
Push-Location "lambdas/rust-sa-solver"
try {
    Write-Host "Building Rust SA Lambda (arm64, release, zip)..." -ForegroundColor Cyan
    cargo lambda build --release --arm64 --output-format zip
    $zipPath = "target/lambda/bootstrap/bootstrap.zip"
    if (Test-Path $zipPath) {
        $sizeMB = [Math]::Round((Get-Item $zipPath).Length / 1MB, 2)
        Write-Host "Success! Built $zipPath ($sizeMB MB)" -ForegroundColor Green
    } else {
        throw "Expected zip not found at $zipPath"
    }
} finally {
    Pop-Location
}