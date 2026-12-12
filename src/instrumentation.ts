import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import {
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';

const SUPERLOG_OTLP_ENDPOINT = 'https://superlog.sh/api/ingest';
const SERVICE_NAME = 'nexora-messenger';

/**
 * An ingest key on its own is enough to export to Superlog: fill the standard OTLP
 * variables from it when nothing else configured the exporter. Values already set win,
 * and with no key and no OTLP configuration telemetry stays off.
 */
function applyIngestKey(): void {
  if (process.env.OTEL_EXPORTER_OTLP_HEADERS) return;
  const ingestKey = process.env.SUPERLOG_INGEST_KEY ?? '';
  if (!ingestKey.startsWith('sl_ingest_')) return;
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT ||= SUPERLOG_OTLP_ENDPOINT;
  process.env.OTEL_EXPORTER_OTLP_PROTOCOL ||= 'http/protobuf';
  process.env.OTEL_EXPORTER_OTLP_HEADERS = `x-api-key=${ingestKey}`;
}

let sdk: NodeSDK | undefined;

function startTelemetry(): void {
  applyIngestKey();
  if (!process.env.OTEL_EXPORTER_OTLP_ENDPOINT || !process.env.OTEL_EXPORTER_OTLP_HEADERS) return;

  sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: SERVICE_NAME,
      [ATTR_SERVICE_VERSION]: process.env.GIT_COMMIT_SHA ?? 'dev',
      [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: process.env.NODE_ENV ?? 'development',
    }),
    traceExporter: new OTLPTraceExporter(),
    metricReaders: [new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter() })],
    logRecordProcessors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() })],
    instrumentations: [
      getNodeAutoInstrumentations({
        '@opentelemetry/instrumentation-fs': { enabled: false },
      }),
    ],
  });
  sdk.start();
}

/** Flush buffered telemetry; called from the app's own shutdown path. */
export async function shutdownTelemetry(): Promise<void> {
  const active = sdk;
  sdk = undefined;
  if (!active) return;
  await active.shutdown().catch(() => undefined);
}

startTelemetry();
