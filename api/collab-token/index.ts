import type { AzureFunction, Context } from "@azure/functions";

const httpTrigger: AzureFunction = async function (
  context: Context
): Promise<void> {
  context.res = {
    status: 410,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    },
    body: { error: "Collaboration has been retired. Room tokens are no longer issued." },
  };
};

export default httpTrigger;
