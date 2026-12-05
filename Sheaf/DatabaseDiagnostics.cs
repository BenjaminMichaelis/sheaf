using Microsoft.Extensions.Diagnostics.HealthChecks;

using Sheaf.Data;

namespace Sheaf;

public static class DatabaseDiagnostics
{
    /// <summary>The name Aspire registers the database health check under (the context's type name).</summary>
    public const string HealthCheckName = nameof(ApplicationDbContext);

    /// <summary>
    /// How long the database health check may take. It runs in the startup probe, and EF keeps retrying a failed
    /// connection (its own retry window plus the retrying execution strategy), so an unbounded check would outlast the
    /// probe and look like a hung app instead of an unhealthy one.
    /// </summary>
    public static readonly TimeSpan HealthCheckTimeout = TimeSpan.FromSeconds(5);

    extension(WebApplicationBuilder builder)
    {
        /// <summary>
        /// Aspire's database health check and SqlClient tracing for the context <c>AddDatabase</c> registered
        /// (https://aspire.dev/integrations/databases/efcore/sql-server/).
        /// </summary>
        public WebApplicationBuilder AddDatabaseDiagnostics()
        {
            builder.EnrichSqlServerDbContext<ApplicationDbContext>(settings =>
            {
                // UseAzureSql already retries transient errors.
                settings.DisableRetry = true;
                // The Azure Monitor exporter traces SqlClient itself, so Aspire's tracing would record each query twice.
                settings.DisableTracing = !string.IsNullOrEmpty(builder.Configuration["APPLICATIONINSIGHTS_CONNECTION_STRING"]);
            });
            builder.Services.PostConfigure<HealthCheckServiceOptions>(options =>
            {
                foreach (HealthCheckRegistration registration in options.Registrations.Where(r => r.Name == HealthCheckName))
                {
                    registration.Timeout = HealthCheckTimeout;
                }
            });

            return builder;
        }
    }
}
