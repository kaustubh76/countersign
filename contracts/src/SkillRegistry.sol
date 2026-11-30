// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {AgentIdGated} from "./AgentIdGated.sol";
import {IAgentID} from "./interfaces/IAgentID.sol";
import {ISkillRegistry} from "./interfaces/ISkillRegistry.sol";

/// @title  SkillRegistry
/// @notice Registers immutable versions of AI-agent skills. A version is:
///         - the hash of the skill's files (`contentHash`);
///         - the permission manifest the skill declares: the contracts and functions it calls, and the
///           approvals and transfers those calls may cause;
///         - the Agent ID of the author who registered it.
///         Countersign.sol records usage claims against these versions, and an off-chain verifier
///         checks each claim against the manifest stored here. This contract holds no funds and
///         accepts no native value.
///
/// @dev    versionId = keccak256(abi.encode(contentHash, manifestHash, registrantAgentId)).
///         Because the registrant is part of the id, registering someone else's content first gains
///         nothing. The canonical version is the one whose registrant matches the `publisher` named
///         inside the hashed content, and every pre-flight recomputes the id locally.
///
///         Owner permissions (disclosed): `setAttester(address,bool)` (add or remove a Red-Line attester),
///         plus the Ownable2Step functions `transferOwnership`, `acceptOwnership` and `renounceOwnership`.
///         The owner cannot edit, delete or pause versions, manifests, endorsements or attestations, and
///         cannot move any user's assets.
///
///         Attester permissions (disclosed): `attest`, and `revokeAttestation` of its own attestations.
///         There can be several attesters; each attestation is kept per attester, and it counts only while
///         its attester is enabled. An attestation caches the result of the open-source Red-Line Check:
///         anyone can re-run the check from the stored checker commit and compare the report hash.
contract SkillRegistry is ISkillRegistry, AgentIdGated, Ownable2Step {
    // ── manifest vocabulary ────────────────────────────────────────────────────────────────────────

    /// @notice An author-owned contract. A countersign must cite at least one tx to an endorsed anchor.
    uint8 public constant ANCHOR = 1;
    /// @notice A contract that may pull the user's tokens under a declared approve flow (an escrow, say).
    uint8 public constant PULL = 2;

    uint8 public constant FLOW_APPROVE = 0;
    uint8 public constant FLOW_TRANSFER = 1;

    uint256 public constant MAX_TARGETS = 16;
    uint256 public constant MAX_PERMISSIONS = 64;
    uint256 public constant MAX_FLOWS = 32;
    uint256 public constant MAX_URI_BYTES = 512;
    uint256 public constant MAX_PAGE = 100;
    /// @notice At most this many attesters are enabled at once.
    uint256 public constant MAX_ATTESTERS = 16;
    /// @notice At most this many distinct attesters can attest one version (keeps `attestationsOf` bounded).
    uint256 public constant MAX_ATTESTATIONS = 32;

    /// @notice Results of `checkCall`, the manifest check the GuardedExecutor enforces on-chain.
    uint8 public constant CALL_OK = 0;
    uint8 public constant CALL_UNKNOWN_VERSION = 1;
    uint8 public constant CALL_UNDECLARED_TARGET = 2;
    uint8 public constant CALL_UNDECLARED_FUNCTION = 3;
    uint8 public constant CALL_VALUE_OVER_CAP = 4;
    uint8 public constant CALL_CODE_CHANGED = 5;

    bytes4 private constant OWNER_SELECTOR = 0x8da5cb5b; // owner()
    bytes4 private constant HAS_ROLE_SELECTOR = 0x91d14854; // hasRole(bytes32,address)
    uint256 private constant OWNER_PROBE_GAS = 50_000;

    /// @notice A contract the skill calls, as declared by the author.
    /// @param target   The contract address.
    /// @param impl     The EIP-1967 implementation it is expected to run, or zero if it is not a proxy.
    /// @param maxValue Maximum native value (wei) per call to this target.
    /// @param flags    ANCHOR and/or PULL.
    struct TargetIn {
        address target;
        address impl;
        uint96 maxValue;
        uint8 flags;
    }

    /// @notice A function selector the skill may call on targets[targetIndex].
    struct Permission {
        uint8 targetIndex;
        bytes4 selector;
    }

    /// @notice An approval (kind 0) or a transfer (kind 1) the skill's calls may cause, with its cap.
    ///         For an approval the counterparty is the spender; for a transfer it is the recipient.
    ///         token == address(0) means native BNB (transfers only).
    struct Flow {
        address token;
        address counterparty;
        uint8 kind;
        uint256 cap;
    }

    /// @notice A stored target, with its code fingerprint at registration and its anchor endorser.
    struct Target {
        address target;
        uint96 maxValue;
        address impl;
        uint8 flags;
        address endorser;
        bytes32 codehash;
    }

    struct Version {
        bytes32 contentHash;
        bytes32 manifestHash;
        uint256 registrantAgentId;
        address registrant;
        uint64 registeredBlock;
        uint64 registeredAt;
        string contentURI;
    }

    struct Attestation {
        address attester;
        uint64 blockNumber;
        uint32 rulesChecked;
        uint32 rulesPassed;
        bytes20 checkerCommit;
        bool revoked;
        bytes32 reportHash;
    }

    mapping(address account => bool) public isAttester;
    uint256 public attesterCount;
    uint256 public uniqueAgents;

    mapping(bytes32 versionId => Version) private _versions;
    mapping(bytes32 versionId => Target[]) private _targets;
    mapping(bytes32 versionId => Permission[]) private _permissions;
    mapping(bytes32 versionId => Flow[]) private _flows;
    mapping(bytes32 versionId => mapping(address attester => Attestation)) private _attestations;
    mapping(bytes32 versionId => address[]) private _attestedBy;
    mapping(bytes32 contentHash => bytes32[]) private _byContent;
    mapping(uint256 agentId => bool) private _seenAgent;
    bytes32[] private _versionLog;

    event VersionRegistered(
        bytes32 indexed versionId,
        bytes32 indexed contentHash,
        address indexed registrant,
        bytes32 manifestHash,
        string contentURI
    );
    event AnchorEndorsed(bytes32 indexed versionId, uint8 targetIndex, address endorser);
    event Attested(
        bytes32 indexed versionId,
        address attester,
        uint32 rulesChecked,
        uint32 rulesPassed,
        bytes20 checkerCommit,
        bytes32 reportHash
    );
    event AttestationRevoked(bytes32 indexed versionId, address attester);
    event AttesterSet(address indexed account, bool enabled);

    error ZeroContentHash();
    error BadContentURI(uint256 length);
    error EmptyManifest();
    error TooMany(uint256 got, uint256 max);
    error DuplicateTarget(address target);
    error BadFlags(uint8 flags);
    error BadIndex(uint256 index);
    error BadFlowKind(uint8 kind);
    error NativeApproval();
    error ZeroCounterparty();
    error UnlimitedCap(address token, address counterparty);
    error VersionExists(bytes32 versionId);
    error UnknownVersion(bytes32 versionId);
    error NotAnchor(uint256 targetIndex);
    error AlreadyEndorsed(uint256 targetIndex);
    error NotTargetOwner(address target);
    error NotDeployer(address target);
    error NotAttester();
    error BadRuleMask(uint32 rulesChecked, uint32 rulesPassed);
    error NoAttestation(bytes32 versionId);
    error ZeroAttester();

    constructor(IAgentID agentId, address initialOwner, address initialAttester)
        AgentIdGated(agentId)
        Ownable(initialOwner)
    {
        if (initialAttester != address(0)) _setAttester(initialAttester, true);
    }

    // ── writes ────────────────────────────────────────────────────────────────────────────────────

    /// @notice Register a skill version. The caller must hold an Agent ID.
    ///         Anchors whose `owner()` is the caller are endorsed in the same call.
    function register(
        bytes32 contentHash,
        string calldata contentURI,
        TargetIn[] calldata targets,
        Permission[] calldata permissions,
        Flow[] calldata flows
    ) external returns (bytes32 versionId) {
        uint256 agentId = _agentIdOf(msg.sender);
        _checkShape(contentHash, bytes(contentURI).length, targets.length, permissions.length, flows.length);
        bytes32 manifestHash = keccak256(abi.encode(targets, permissions, flows));
        versionId = keccak256(abi.encode(contentHash, manifestHash, agentId));
        _storeVersion(versionId, contentHash, manifestHash, agentId, contentURI);
        _storeTargets(versionId, targets);
        _storePermissions(versionId, permissions, targets.length);
        _storeFlows(versionId, flows);
    }

    /// @notice Endorse an ANCHOR target as its controller: the contract's `owner()`, or an AccessControl
    ///         default admin (`hasRole(0x00, caller)`). Proves that the author controls the contract that
    ///         countersigns must touch.
    function endorseAnchor(bytes32 versionId, uint8 targetIndex) external {
        Target storage t = _unendorsedAnchor(versionId, targetIndex);
        if (!_controls(t.target, msg.sender)) revert NotTargetOwner(t.target);
        _endorse(versionId, targetIndex, t);
    }

    /// @notice Endorse an ANCHOR target as the account that deployed it, for contracts with no owner or
    ///         admin role. The proof is the CREATE address itself: `target` must equal the address derived
    ///         from the caller and `deployNonce` (the nonce of the deployment transaction).
    function endorseAnchorAsDeployer(bytes32 versionId, uint8 targetIndex, uint64 deployNonce) external {
        Target storage t = _unendorsedAnchor(versionId, targetIndex);
        if (computeCreateAddress(msg.sender, deployNonce) != t.target) revert NotDeployer(t.target);
        _endorse(versionId, targetIndex, t);
    }

    /// @notice Record the result of the open-source Red-Line Check for a version. Enabled attesters only;
    ///         a new attestation by the same attester replaces its previous one.
    /// @param rulesChecked  Bitmask of the rules that were run (bit n-1 = red line n).
    /// @param rulesPassed   Bitmask of the rules that passed; must be a subset of rulesChecked.
    /// @param checkerCommit The git commit of the checker that produced the report.
    /// @param reportHash    keccak256 of the canonical report JSON (published with the result).
    function attest(
        bytes32 versionId,
        uint32 rulesChecked,
        uint32 rulesPassed,
        bytes20 checkerCommit,
        bytes32 reportHash
    ) external {
        if (!isAttester[msg.sender]) revert NotAttester();
        if (_versions[versionId].registeredBlock == 0) revert UnknownVersion(versionId);
        if (rulesPassed & ~rulesChecked != 0) revert BadRuleMask(rulesChecked, rulesPassed);
        if (_attestations[versionId][msg.sender].blockNumber == 0) {
            address[] storage by = _attestedBy[versionId];
            if (by.length >= MAX_ATTESTATIONS) revert TooMany(by.length + 1, MAX_ATTESTATIONS);
            by.push(msg.sender);
        }
        _attestations[versionId][msg.sender] = Attestation({
            attester: msg.sender,
            blockNumber: uint64(block.number),
            rulesChecked: rulesChecked,
            rulesPassed: rulesPassed,
            checkerCommit: checkerCommit,
            revoked: false,
            reportHash: reportHash
        });
        emit Attested(versionId, msg.sender, rulesChecked, rulesPassed, checkerCommit, reportHash);
    }

    /// @notice Withdraw your own attestation, e.g. if the checker had a bug. Works even after the owner
    ///         disabled you, so a retired key can still take back what it signed.
    function revokeAttestation(bytes32 versionId) external {
        Attestation storage a = _attestations[versionId][msg.sender];
        if (a.blockNumber == 0) revert NoAttestation(versionId);
        a.revoked = true;
        emit AttestationRevoked(versionId, msg.sender);
    }

    /// @notice Enable or disable a Red-Line attester. Owner only; this is the owner's only power over the
    ///         registry. A disabled attester's attestations stop counting (see `attestationsOf`).
    function setAttester(address account, bool enabled) external onlyOwner {
        _setAttester(account, enabled);
    }

    // ── views ─────────────────────────────────────────────────────────────────────────────────────

    function exists(bytes32 versionId) external view returns (bool) {
        return _versions[versionId].registeredBlock != 0;
    }

    /// @inheritdoc ISkillRegistry
    function authorOf(bytes32 versionId)
        external
        view
        returns (address registrant, uint256 registrantAgentId, uint64 registeredBlock)
    {
        Version storage v = _versions[versionId];
        return (v.registrant, v.registrantAgentId, v.registeredBlock);
    }

    /// @return The version (all zero fields if it does not exist).
    function getVersion(bytes32 versionId) external view returns (Version memory) {
        return _versions[versionId];
    }

    function getManifest(bytes32 versionId)
        external
        view
        returns (Target[] memory targets, Permission[] memory permissions, Flow[] memory flows)
    {
        return (_targets[versionId], _permissions[versionId], _flows[versionId]);
    }

    /// @return The attestation `attester_` recorded for the version (blockNumber == 0 if there is none).
    function getAttestation(bytes32 versionId, address attester_) external view returns (Attestation memory) {
        return _attestations[versionId][attester_];
    }

    /// @notice Every attestation recorded for a version, in the order its attesters first attested.
    /// @return list   The attestations.
    /// @return active Whether each one counts now: its attester is still enabled and it is not revoked.
    function attestationsOf(bytes32 versionId) external view returns (Attestation[] memory list, bool[] memory active) {
        address[] storage by = _attestedBy[versionId];
        list = new Attestation[](by.length);
        active = new bool[](by.length);
        for (uint256 i; i < by.length; ++i) {
            Attestation storage a = _attestations[versionId][by[i]];
            list[i] = a;
            active[i] = isAttester[by[i]] && !a.revoked;
        }
    }

    /// @inheritdoc ISkillRegistry
    function checkCall(bytes32 versionId, address target, bytes4 selector, uint256 value)
        external
        view
        returns (uint8)
    {
        if (_versions[versionId].registeredBlock == 0) return CALL_UNKNOWN_VERSION;
        Target[] storage targets = _targets[versionId];
        for (uint256 i; i < targets.length; ++i) {
            Target storage t = targets[i];
            if (t.target != target) continue;
            Permission[] storage permissions = _permissions[versionId];
            bool declared;
            for (uint256 j; j < permissions.length; ++j) {
                if (permissions[j].targetIndex == i && permissions[j].selector == selector) {
                    declared = true;
                    break;
                }
            }
            if (!declared) return CALL_UNDECLARED_FUNCTION;
            if (value > t.maxValue) return CALL_VALUE_OVER_CAP;
            if (target.codehash != t.codehash) return CALL_CODE_CHANGED;
            return CALL_OK;
        }
        return CALL_UNDECLARED_TARGET;
    }

    function versionCount() external view returns (uint256) {
        return _versionLog.length;
    }

    /// @notice Registered version ids in registration order. Returns at most MAX_PAGE entries.
    function versionsPage(uint256 offset, uint256 limit) external view returns (bytes32[] memory) {
        return _page(_versionLog, offset, limit);
    }

    /// @notice Every version registered for a content hash: the canonical one plus any squatters.
    function versionsByContent(bytes32 contentHash, uint256 offset, uint256 limit)
        external
        view
        returns (bytes32[] memory page, uint256 total)
    {
        bytes32[] storage list = _byContent[contentHash];
        return (_page(list, offset, limit), list.length);
    }

    /// @notice The address CREATE gives a contract deployed by `deployer` at `nonce` (RLP-encoded, as the
    ///         EVM does). Used by `endorseAnchorAsDeployer`; exposed so clients can cross-check.
    function computeCreateAddress(address deployer, uint64 nonce) public pure returns (address) {
        bytes memory rlp;
        // casts below are safe: each branch only runs when the nonce fits the narrower type
        // forge-lint: disable-start(unsafe-typecast)
        if (nonce == 0) rlp = abi.encodePacked(bytes1(0xd6), bytes1(0x94), deployer, bytes1(0x80));
        else if (nonce < 0x80) rlp = abi.encodePacked(bytes1(0xd6), bytes1(0x94), deployer, uint8(nonce));
        else if (nonce <= 0xff) rlp = abi.encodePacked(bytes1(0xd7), bytes1(0x94), deployer, bytes1(0x81), uint8(nonce));
        else if (nonce <= 0xffff) rlp = abi.encodePacked(bytes1(0xd8), bytes1(0x94), deployer, bytes1(0x82), uint16(nonce));
        else if (nonce <= 0xffffff) rlp = abi.encodePacked(bytes1(0xd9), bytes1(0x94), deployer, bytes1(0x83), uint24(nonce));
        else if (nonce <= 0xffffffff) rlp = abi.encodePacked(bytes1(0xda), bytes1(0x94), deployer, bytes1(0x84), uint32(nonce));
        else if (nonce <= 0xffffffffff) rlp = abi.encodePacked(bytes1(0xdb), bytes1(0x94), deployer, bytes1(0x85), uint40(nonce));
        else if (nonce <= 0xffffffffffff) rlp = abi.encodePacked(bytes1(0xdc), bytes1(0x94), deployer, bytes1(0x86), uint48(nonce));
        else if (nonce <= 0xffffffffffffff) rlp = abi.encodePacked(bytes1(0xdd), bytes1(0x94), deployer, bytes1(0x87), uint56(nonce));
        else rlp = abi.encodePacked(bytes1(0xde), bytes1(0x94), deployer, bytes1(0x88), nonce);
        return address(uint160(uint256(keccak256(rlp))));
        // forge-lint: disable-end(unsafe-typecast)
    }

    /// @notice The exact hashes register() would compute. Lets clients cross-check their ABI encoding.
    function computeVersionId(
        bytes32 contentHash,
        TargetIn[] calldata targets,
        Permission[] calldata permissions,
        Flow[] calldata flows,
        uint256 registrantAgentId
    ) external pure returns (bytes32 manifestHash, bytes32 versionId) {
        manifestHash = keccak256(abi.encode(targets, permissions, flows));
        versionId = keccak256(abi.encode(contentHash, manifestHash, registrantAgentId));
    }

    // ── internals ─────────────────────────────────────────────────────────────────────────────────

    function _checkShape(
        bytes32 contentHash,
        uint256 uriLength,
        uint256 targetCount,
        uint256 permissionCount,
        uint256 flowCount
    ) private pure {
        if (contentHash == bytes32(0)) revert ZeroContentHash();
        if (uriLength == 0 || uriLength > MAX_URI_BYTES) revert BadContentURI(uriLength);
        if (targetCount == 0) revert EmptyManifest();
        if (targetCount > MAX_TARGETS) revert TooMany(targetCount, MAX_TARGETS);
        if (permissionCount > MAX_PERMISSIONS) revert TooMany(permissionCount, MAX_PERMISSIONS);
        if (flowCount > MAX_FLOWS) revert TooMany(flowCount, MAX_FLOWS);
    }

    function _storeVersion(
        bytes32 versionId,
        bytes32 contentHash,
        bytes32 manifestHash,
        uint256 agentId,
        string calldata contentURI
    ) private {
        Version storage v = _versions[versionId];
        if (v.registeredBlock != 0) revert VersionExists(versionId);
        v.contentHash = contentHash;
        v.manifestHash = manifestHash;
        v.registrantAgentId = agentId;
        v.registrant = msg.sender;
        v.registeredBlock = uint64(block.number);
        v.registeredAt = uint64(block.timestamp);
        v.contentURI = contentURI;
        _byContent[contentHash].push(versionId);
        _versionLog.push(versionId);
        if (!_seenAgent[agentId]) {
            _seenAgent[agentId] = true;
            ++uniqueAgents;
        }
        emit VersionRegistered(versionId, contentHash, msg.sender, manifestHash, contentURI);
    }

    function _storeTargets(bytes32 versionId, TargetIn[] calldata targets) private {
        Target[] storage stored = _targets[versionId];
        for (uint256 i; i < targets.length; ++i) {
            TargetIn calldata t = targets[i];
            if (t.target.code.length == 0) revert NotAContract(t.target);
            if (t.impl != address(0) && t.impl.code.length == 0) revert NotAContract(t.impl);
            if ((t.flags & ~(ANCHOR | PULL)) != 0) revert BadFlags(t.flags);
            for (uint256 j; j < i; ++j) {
                if (targets[j].target == t.target) revert DuplicateTarget(t.target);
            }
            address endorser;
            if ((t.flags & ANCHOR) != 0 && _controls(t.target, msg.sender)) endorser = msg.sender;
            stored.push(
                Target({
                    target: t.target,
                    maxValue: t.maxValue,
                    impl: t.impl,
                    flags: t.flags,
                    endorser: endorser,
                    codehash: t.target.codehash
                })
            );
            // casting to 'uint8' is safe because i < targets.length <= MAX_TARGETS (16)
            // forge-lint: disable-next-line(unsafe-typecast)
            if (endorser != address(0)) emit AnchorEndorsed(versionId, uint8(i), endorser);
        }
    }

    function _storePermissions(bytes32 versionId, Permission[] calldata permissions, uint256 targetCount)
        private
    {
        Permission[] storage stored = _permissions[versionId];
        for (uint256 i; i < permissions.length; ++i) {
            if (permissions[i].targetIndex >= targetCount) revert BadIndex(permissions[i].targetIndex);
            stored.push(permissions[i]);
        }
    }

    function _storeFlows(bytes32 versionId, Flow[] calldata flows) private {
        Flow[] storage stored = _flows[versionId];
        for (uint256 i; i < flows.length; ++i) {
            Flow calldata f = flows[i];
            if (f.kind > FLOW_TRANSFER) revert BadFlowKind(f.kind);
            if (f.kind == FLOW_APPROVE && f.token == address(0)) revert NativeApproval();
            if (f.counterparty == address(0)) revert ZeroCounterparty();
            // Unlimited caps are refused outright: red line #3 is built into the protocol.
            if (f.cap == type(uint256).max) revert UnlimitedCap(f.token, f.counterparty);
            stored.push(f);
        }
    }

    function _unendorsedAnchor(bytes32 versionId, uint8 targetIndex) private view returns (Target storage t) {
        if (_versions[versionId].registeredBlock == 0) revert UnknownVersion(versionId);
        Target[] storage targets = _targets[versionId];
        if (targetIndex >= targets.length) revert BadIndex(targetIndex);
        t = targets[targetIndex];
        if (t.flags & ANCHOR == 0) revert NotAnchor(targetIndex);
        if (t.endorser != address(0)) revert AlreadyEndorsed(targetIndex);
    }

    function _endorse(bytes32 versionId, uint8 targetIndex, Target storage t) private {
        t.endorser = msg.sender;
        emit AnchorEndorsed(versionId, targetIndex, msg.sender);
    }

    /// @dev The account controls the target: it is `owner()`, or holds AccessControl's default admin role.
    function _controls(address target, address account) private view returns (bool) {
        return _probeOwner(target) == account || _probeAdmin(target, account);
    }

    /// @dev `hasRole(0x00, account)`, read without trusting the target: bounded gas, 32 bytes, must be exactly 1.
    function _probeAdmin(address target, address account) private view returns (bool) {
        bool ok;
        uint256 size;
        uint256 word;
        bytes4 selector = HAS_ROLE_SELECTOR;
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            mstore(ptr, selector)
            mstore(add(ptr, 4), 0)
            mstore(add(ptr, 36), account)
            ok := staticcall(OWNER_PROBE_GAS, target, ptr, 68, ptr, 32)
            size := returndatasize()
            word := mload(ptr)
        }
        return ok && size >= 32 && word == 1;
    }

    function _setAttester(address account, bool enabled) private {
        if (account == address(0)) revert ZeroAttester();
        if (isAttester[account] == enabled) return;
        if (enabled && attesterCount >= MAX_ATTESTERS) revert TooMany(attesterCount + 1, MAX_ATTESTERS);
        isAttester[account] = enabled;
        if (enabled) ++attesterCount;
        else --attesterCount;
        emit AttesterSet(account, enabled);
    }

    /// @dev Reads `owner()` without trusting the target: bounded gas, at most 32 bytes copied (a large
    ///      return payload can't be used to burn gas), and a dirty word is treated as "no owner".
    function _probeOwner(address target) private view returns (address result) {
        bool ok;
        uint256 size;
        uint256 word;
        bytes4 selector = OWNER_SELECTOR;
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            mstore(ptr, selector)
            ok := staticcall(OWNER_PROBE_GAS, target, ptr, 4, ptr, 32)
            size := returndatasize()
            word := mload(ptr)
        }
        if (!ok || size < 32 || word >> 160 != 0) return address(0);
        // casting to 'uint160' is safe because the line above returned unless the upper 96 bits are zero
        // forge-lint: disable-next-line(unsafe-typecast)
        result = address(uint160(word));
    }

    function _page(bytes32[] storage list, uint256 offset, uint256 limit)
        private
        view
        returns (bytes32[] memory page)
    {
        uint256 length = list.length;
        if (offset >= length) return new bytes32[](0);
        if (limit > MAX_PAGE) limit = MAX_PAGE;
        uint256 end = offset + limit;
        if (end > length) end = length;
        page = new bytes32[](end - offset);
        for (uint256 i; i < page.length; ++i) {
            page[i] = list[offset + i];
        }
    }
}
