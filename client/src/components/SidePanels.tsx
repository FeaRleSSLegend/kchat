import { useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, AtSign, FlaskConical, LogIn, LogOut, Plus } from "lucide-react";
import { apiErrorMessage } from "../api";
import type { Conversation, User } from "../types";
import { Avatar } from "./Avatar";
import { CatIllustration, FoxIllustration, OwlIllustration } from "./Illustrations";
import { Modal } from "./Modal";

export type PanelKind = "new" | "groups" | "profile";

type Props = {
  kind: PanelKind;
  user: User;
  conversations: Conversation[];
  connected: boolean;
  onStartDm: (username: string) => Promise<void>;
  onCreateGroup: (name: string) => Promise<void>;
  onJoinGroup: (name: string) => Promise<void>;
  onSelectConversation: (conversation: Conversation) => void;
  onLogout: () => void;
  onBack: () => void;
  onOpenLab?: () => void;
};

export function SidePanels({
  kind,
  user,
  conversations,
  connected,
  onStartDm,
  onCreateGroup,
  onJoinGroup,
  onSelectConversation,
  onLogout,
  onBack,
  onOpenLab,
}: Props) {
  const titles: Record<PanelKind, string> = {
    new: "New chat",
    groups: "Groups",
    profile: "Profile",
  };

  return (
    <div className="panel-inner">
      <header className="panel-header">
        <button
          type="button"
          className="icon-button"
          onClick={onBack}
          aria-label="Close panel"
        >
          <ArrowLeft size={20} aria-hidden="true" />
        </button>
        <h2>{titles[kind]}</h2>
      </header>

      <div className="panel-body">
        {kind === "new" ? <NewChatForm onStartDm={onStartDm} /> : null}
        {kind === "groups" ? (
          <GroupsPanel
            conversations={conversations}
            onCreateGroup={onCreateGroup}
            onJoinGroup={onJoinGroup}
            onSelectConversation={onSelectConversation}
          />
        ) : null}
        {kind === "profile" ? (
          <ProfilePanel
            user={user}
            connected={connected}
            onLogout={onLogout}
            onOpenLab={onOpenLab}
          />
        ) : null}
      </div>
    </div>
  );
}

function NewChatForm({
  onStartDm,
}: {
  onStartDm: (username: string) => Promise<void>;
}) {
  const [username, setUsername] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = username.trim();
    if (!name) {
      setError("Enter a username.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onStartDm(name);
      setUsername("");
    } catch (startError) {
      setError(apiErrorMessage(startError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="panel-section" onSubmit={handleSubmit}>
      <label className="panel-label" htmlFor="panel-dm-username">
        Username
      </label>
      <div className="input-row">
        <div className="field-input">
          <AtSign size={18} aria-hidden="true" />
          <input
            id="panel-dm-username"
            type="text"
            className="with-icon"
            value={username}
            onChange={(event) => {
              setUsername(event.target.value);
              if (error) setError("");
            }}
            placeholder="Username"
            autoComplete="off"
            maxLength={20}
          />
        </div>
        <button type="submit" className="panel-button" disabled={busy}>
          {busy ? "Starting" : "Start"}
        </button>
      </div>
      {error ? <p className="inline-error">{error}</p> : null}
      <p className="panel-hint">Enter a username to open a direct message.</p>
    </form>
  );
}

function GroupsPanel({
  conversations,
  onCreateGroup,
  onJoinGroup,
  onSelectConversation,
}: {
  conversations: Conversation[];
  onCreateGroup: (name: string) => Promise<void>;
  onJoinGroup: (name: string) => Promise<void>;
  onSelectConversation: (conversation: Conversation) => void;
}) {
  const [createOpen, setCreateOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);

  const [createName, setCreateName] = useState("");
  const [createError, setCreateError] = useState("");
  const [createBusy, setCreateBusy] = useState(false);

  const [joinName, setJoinName] = useState("");
  const [joinError, setJoinError] = useState("");
  const [joinBusy, setJoinBusy] = useState(false);

  const myGroups = conversations.filter(
    (conversation) => conversation.type === "group",
  );

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = createName.trim();
    if (!name) {
      setCreateError("Enter a group name.");
      return;
    }
    setCreateBusy(true);
    setCreateError("");
    try {
      await onCreateGroup(name);
      setCreateName("");
      setCreateOpen(false);
    } catch (groupError) {
      setCreateError(apiErrorMessage(groupError));
    } finally {
      setCreateBusy(false);
    }
  };

  const handleJoin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = joinName.trim();
    if (!name) {
      setJoinError("Enter a group name.");
      return;
    }
    setJoinBusy(true);
    setJoinError("");
    try {
      await onJoinGroup(name);
      setJoinName("");
      setJoinOpen(false);
    } catch (groupError) {
      setJoinError(apiErrorMessage(groupError));
    } finally {
      setJoinBusy(false);
    }
  };

  return (
    <>
      <section className="panel-section">
        <div className="panel-actions">
          <button
            type="button"
            className="panel-action"
            onClick={() => setCreateOpen(true)}
          >
            <Plus size={18} aria-hidden="true" />
            Create group
          </button>
          <button
            type="button"
            className="panel-action"
            onClick={() => setJoinOpen(true)}
          >
            <LogIn size={18} aria-hidden="true" />
            Join group
          </button>
        </div>
      </section>

      <section className="panel-section">
        <h3 className="panel-heading">My groups</h3>
        {myGroups.length === 0 ? (
          <p className="panel-hint">No groups yet. Create or join one above.</p>
        ) : (
          <div className="group-list">
            {myGroups.map((group) => (
              <button
                type="button"
                key={group.id}
                className="group-row"
                onClick={() => onSelectConversation(group)}
              >
                <Avatar name={group.name} size={36} kind="group" />
                <span className="group-row-body">
                  <span className="group-row-name">{group.name}</span>
                  <span className="group-row-meta">
                    {group.memberCount} {group.memberCount === 1 ? "member" : "members"}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        label="Create group"
        stripTint="blue"
        illustration={<OwlIllustration />}
      >
        <h3 className="modal-heading">Create group</h3>
        <form className="modal-form" onSubmit={handleCreate}>
          <div className="field-input">
            <input
              type="text"
              value={createName}
              onChange={(event) => {
                setCreateName(event.target.value);
                if (createError) setCreateError("");
              }}
              placeholder="Group name"
              aria-label="Group name to create"
              autoComplete="off"
              maxLength={40}
            />
          </div>
          <button type="submit" className="primary-button" disabled={createBusy}>
            {createBusy ? "Creating" : "Create"}
          </button>
        </form>
        {createError ? <p className="inline-error">{createError}</p> : null}
      </Modal>

      <Modal
        open={joinOpen}
        onClose={() => setJoinOpen(false)}
        label="Join group"
        stripTint="mint"
        illustration={<CatIllustration />}
      >
        <h3 className="modal-heading">Join group</h3>
        <form className="modal-form" onSubmit={handleJoin}>
          <div className="field-input">
            <input
              type="text"
              value={joinName}
              onChange={(event) => {
                setJoinName(event.target.value);
                if (joinError) setJoinError("");
              }}
              placeholder="Group name"
              aria-label="Group name to join"
              autoComplete="off"
              maxLength={40}
            />
          </div>
          <button type="submit" className="primary-button" disabled={joinBusy}>
            {joinBusy ? "Joining" : "Join"}
          </button>
        </form>
        {joinError ? <p className="inline-error">{joinError}</p> : null}
      </Modal>
    </>
  );
}

function ProfilePanel({
  user,
  connected,
  onLogout,
  onOpenLab,
}: {
  user: User;
  connected: boolean;
  onLogout: () => void;
  onOpenLab?: () => void;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const showLab = user.username === "Kazu" && onOpenLab !== undefined;

  return (
    <>
      <section className="panel-section">
        <div className="profile-card">
          <Avatar name={user.username} size={72} online={connected} />
          <div className="profile-name">{user.username}</div>
          <div className="profile-status">{connected ? "Online" : "Offline"}</div>
          <button
            type="button"
            className="logout-button"
            onClick={() => setConfirmOpen(true)}
          >
            <LogOut size={18} aria-hidden="true" />
            Log out
          </button>
        </div>

        <Modal
          open={confirmOpen}
          onClose={() => setConfirmOpen(false)}
          label="Confirm log out"
          stripTint="scarlet"
          illustration={<FoxIllustration />}
        >
          <h3 className="modal-heading">Leave Kchat?</h3>
          <p className="modal-text">You will need to log in again to see your chats.</p>
          <div className="modal-actions">
            <button
              type="button"
              className="button-neutral"
              onClick={() => setConfirmOpen(false)}
            >
              Cancel
            </button>
            <button type="button" className="button-scarlet" onClick={onLogout}>
              <LogOut size={16} aria-hidden="true" />
              Log out
            </button>
          </div>
        </Modal>
      </section>

      {showLab ? (
        <section className="panel-section">
          <button type="button" className="panel-action" onClick={onOpenLab}>
            <FlaskConical size={18} aria-hidden="true" />
            Lab
          </button>
          <p className="panel-hint">
            Run the TCP vs UDP comparison script on the server.
          </p>
        </section>
      ) : null}
    </>
  );
}
