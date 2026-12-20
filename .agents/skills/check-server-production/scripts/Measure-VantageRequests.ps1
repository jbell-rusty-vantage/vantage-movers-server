[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidateSet('vantage-movers-main-server', 'vantage-admin', 'vantage-movers-clients',
        'vantage-movers-clients-main-site', 'vantage-movers-mcp', 'vantage-operations-server')]
    [string]$Project,
    [string]$Since = '1h',
    [string]$Until = 'now',
    [string]$Query,
    [ValidateRange(1, 10000)]
    [int]$Limit = 1000
)

$ErrorActionPreference = 'Stop'
$arguments = @('logs', 'requests', '--scope', 'vantage-4d3db9ef', '--project', $Project,
    '--environment', 'production', '--since', $Since, '--until', $Until, '--limit', $Limit, '--json')
if ($Query) { $arguments += @('--query', $Query) }

$lines = & vercel @arguments
if ($LASTEXITCODE -ne 0) { throw "Vercel request query failed for $Project." }

$counts = @{}
$summary = $null
foreach ($line in $lines) {
    $record = ConvertFrom-Json -InputObject $line
    if ($record.type -eq 'request') {
        $status = [string]$record.data.httpStatus
        $counts[$status] = 1 + $counts[$status]
    }
    if ($record.type -eq 'summary') { $summary = $record }
}
if ($null -eq $summary) { throw "Vercel returned an incomplete response for $Project." }

[pscustomobject]@{
    project = $Project
    window = $summary.timeRange
    query = $Query
    returned = $summary.recordsReturned
    httpStatuses = $counts
    hasMore = $summary.pagination.hasMore
    excludedIntervals = $summary.excludedIntervals
} | ConvertTo-Json -Depth 5
