import { useEffect, useRef, useState } from "react";
import type { IProjectCatalogReadService, ProjectCatalogSnapshot } from "@picode/services";
import { useOptionalBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { observeProjectCatalog } from "@/lib/projectCatalogProjection.js";
import { logger } from "@/logger.js";

export function useProjectCatalog() {
  const services = useOptionalBaseWorkspaceServices();
  const service = services?.projectCatalogReadService;
  const observerRef = useRef<ReturnType<typeof observeProjectCatalog> | undefined>(undefined);
  const [state, setState] = useState<{
    service: IProjectCatalogReadService;
    snapshot?: ProjectCatalogSnapshot;
    readFailed?: boolean;
  }>();

  useEffect(() => {
    if (!service) return;
    const observer = observeProjectCatalog(
      service,
      (snapshot) => setState({ service, snapshot }),
      (error) => {
        setState((previous) => ({
          service,
          snapshot: previous?.service === service ? previous.snapshot : undefined,
          readFailed: true,
        }));
        logger.debug("[project-catalog] Read unavailable", {
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
    observerRef.current = observer;
    return () => {
      observerRef.current = undefined;
      observer.dispose();
    };
  }, [service]);

  const snapshot = state?.service === service ? state?.snapshot : undefined;
  return {
    snapshot,
    readFailed: state?.service === service && state?.readFailed === true,
    canRead: service !== undefined,
    actions: services?.projectCatalogActionsService,
    refresh: () => observerRef.current?.refresh(),
  };
}
