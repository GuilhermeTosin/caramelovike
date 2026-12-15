import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  approveOwnershipRequest,
  getPendingOwnershipRequests,
  rejectOwnershipRequest,
  transferBusinessOwnershipByEmail,
} from "@/services/ownership";
import type { OwnerClaimRequest } from "@/types/database";

type UseOwnershipAdminOptions = {
  isAdmin: boolean;
  sessionUserId?: string;
  onAllBusinessesRefresh: () => Promise<unknown>;
  onOwnedBusinessesRefresh: (ownerId?: string) => Promise<unknown>;
  onAdminUsersRefresh: () => void | Promise<unknown>;
};

export function useOwnershipAdmin({
  isAdmin,
  sessionUserId,
  onAllBusinessesRefresh,
  onOwnedBusinessesRefresh,
  onAdminUsersRefresh,
}: UseOwnershipAdminOptions) {
  const [ownershipRequests, setOwnershipRequests] = useState<OwnerClaimRequest[]>([]);
  const [ownershipLoading, setOwnershipLoading] = useState(false);
  const [transferBusinessId, setTransferBusinessId] = useState("");
  const [transferEmail, setTransferEmail] = useState("");

  const loadOwnershipAdminData = async (refreshCatalog = true) => {
    setOwnershipLoading(true);
    const [requests] = await Promise.all([getPendingOwnershipRequests(), refreshCatalog && onAllBusinessesRefresh()]);
    setOwnershipRequests(requests);
    setOwnershipLoading(false);
  };

  useEffect(() => {
    if (!isAdmin) {
      setOwnershipRequests([]);
      return;
    }
    void loadOwnershipAdminData(false);
  }, [isAdmin]);

  const handleApproveOwnership = async (request: OwnerClaimRequest) => {
    const result = await approveOwnershipRequest(request.id);
    if (!result.ok) {
      toast.error(result.error || "Erro ao aprovar solicitação.");
      return;
    }
    toast.success(`Ownership transferido para ${request.requester_name || request.requester_email}.`);
    await Promise.all([loadOwnershipAdminData(), onAdminUsersRefresh()]);
  };

  const handleRejectOwnership = async (request: OwnerClaimRequest) => {
    const result = await rejectOwnershipRequest(request.id);
    if (!result.ok) {
      toast.error(result.error || "Erro ao recusar solicitação.");
      return;
    }
    toast.success("Solicitação recusada.");
    await loadOwnershipAdminData();
  };

  const handleDirectTransfer = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!transferBusinessId || !transferEmail.trim()) {
      toast.error("Selecione o negócio e informe o e-mail do novo dono.");
      return;
    }

    const result = await transferBusinessOwnershipByEmail(transferBusinessId, transferEmail.trim());
    if (!result.ok) {
      toast.error(result.error || "Erro ao transferir ownership.");
      return;
    }

    toast.success("Ownership transferido com sucesso.");
    setTransferBusinessId("");
    setTransferEmail("");
    const refreshTasks: Promise<unknown>[] = [
      loadOwnershipAdminData(),
      Promise.resolve(onAdminUsersRefresh()),
    ];
    if (sessionUserId) {
      refreshTasks.push(onOwnedBusinessesRefresh(sessionUserId));
    }
    await Promise.all(refreshTasks);
  };

  return {
    ownershipRequests,
    ownershipLoading,
    transferBusinessId,
    transferEmail,
    setTransferBusinessId,
    setTransferEmail,
    loadOwnershipAdminData,
    handleApproveOwnership,
    handleRejectOwnership,
    handleDirectTransfer,
  };
}
