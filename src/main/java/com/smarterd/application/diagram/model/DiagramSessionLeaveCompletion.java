package com.smarterd.application.diagram.model;

import com.smarterd.domain.diagram.websocket.model.DrainedUpdates;
import java.util.Objects;

/**
 * room leave 직후 application 후속 처리용 payload.
 */
public final class DiagramSessionLeaveCompletion {

    private final boolean roomEmpty;
    private final DrainedUpdates drainedUpdates;
    private final String roomEpoch;
    private final String leftUserId;
    private final long leftPresenceVersion;

    public DiagramSessionLeaveCompletion(
        boolean roomEmpty,
        DrainedUpdates drainedUpdates,
        String roomEpoch,
        String leftUserId,
        long leftPresenceVersion
    ) {
        this.roomEmpty = roomEmpty;
        this.drainedUpdates = drainedUpdates == null ? DrainedUpdates.EMPTY : drainedUpdates;
        this.roomEpoch = roomEpoch;
        this.leftUserId = leftUserId;
        this.leftPresenceVersion = leftPresenceVersion;
    }

    public boolean roomEmpty() {
        return roomEmpty;
    }

    public DrainedUpdates drainedUpdates() {
        return drainedUpdates;
    }

    public String roomEpoch() {
        return roomEpoch;
    }

    public String leftUserId() {
        return leftUserId;
    }

    public long leftPresenceVersion() {
        return leftPresenceVersion;
    }

    @Override
    public boolean equals(Object o) {
        if (this == o) {
            return true;
        }
        if (!(o instanceof DiagramSessionLeaveCompletion that)) {
            return false;
        }
        return (
            roomEmpty == that.roomEmpty &&
            leftPresenceVersion == that.leftPresenceVersion &&
            Objects.equals(drainedUpdates, that.drainedUpdates) &&
            Objects.equals(roomEpoch, that.roomEpoch) &&
            Objects.equals(leftUserId, that.leftUserId)
        );
    }

    @Override
    public int hashCode() {
        return Objects.hash(roomEmpty, roomEpoch, leftUserId, leftPresenceVersion, drainedUpdates);
    }

    @Override
    public String toString() {
        return (
            "DiagramSessionLeaveCompletion[" +
            "roomEmpty=" +
            roomEmpty +
            ", drainedUpdates=" +
            drainedUpdates +
            ", roomEpoch=" +
            roomEpoch +
            ", leftUserId=" +
            leftUserId +
            ", leftPresenceVersion=" +
            leftPresenceVersion +
            ']'
        );
    }
}
