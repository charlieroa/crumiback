using System;
using System.IO;
using System.Security.Cryptography.X509Certificates;
using System.ServiceModel;
using System.ServiceModel.Channels;
using System.ServiceModel.Security;
using System.Xml;
using System.Threading.Tasks;

// Namespace simulado para el contrato WCF
[ServiceContract(Namespace = "http://wcf.dian.colombia")]
public interface IWcfDianCustomerServices
{
    [OperationContract(Action = "http://wcf.dian.colombia/IWcfDianCustomerServices/SendTestSetAsync", ReplyAction = "http://wcf.dian.colombia/IWcfDianCustomerServices/SendTestSetAsyncResponse")]
    System.Threading.Tasks.Task<SendTestSetAsyncResponse> SendTestSetAsync(SendTestSetAsyncRequest request);
}

[MessageContract(IsWrapped = false)]
public class SendTestSetAsyncRequest
{
    [MessageBodyMember(Name = "SendTestSetAsync", Namespace = "http://wcf.dian.colombia")]
    public SendTestSetAsyncRequestBody Body;
}

[System.Runtime.Serialization.DataContract(Namespace = "http://wcf.dian.colombia")]
public class SendTestSetAsyncRequestBody
{
    [System.Runtime.Serialization.DataMember]
    public string fileName;
    
    [System.Runtime.Serialization.DataMember]
    public string contentFile;
    
    [System.Runtime.Serialization.DataMember]
    public string testSetId;
}

[MessageContract(IsWrapped = false)]
public class SendTestSetAsyncResponse
{
    [MessageBodyMember(Name = "SendTestSetAsyncResponse", Namespace = "http://wcf.dian.colombia")]
    public SendTestSetAsyncResponseBody Body;
}

[System.Runtime.Serialization.DataContract(Namespace = "http://wcf.dian.colombia")]
public class SendTestSetAsyncResponseBody
{
    [System.Runtime.Serialization.DataMember]
    public UploadDocumentResponse SendTestSetAsyncResult;
}

[System.Runtime.Serialization.DataContract(Namespace = "http://schemas.datacontract.org/2004/07/UploadDocumentResponse")]
public class UploadDocumentResponse
{
    [System.Runtime.Serialization.DataMember]
    public string ErrorMessageList;
    
    [System.Runtime.Serialization.DataMember]
    public string ZipKey;
}

class Program
{
    static async Task Main(string[] args)
    {
        if (args.Length < 5)
        {
            Console.WriteLine("Usage: DianSigner <p12Path> <password> <method> <zipContent(base64)> <fileName> <testSetId> <url>");
            Console.WriteLine("Note: zipContent and url are positional. Assuming testSetId is provided");
            return;
        }

        string p12Path = args[0];
        string password = args[1];
        string method = args[2];
        string zipContent = args[3];
        string fileName = args[4];
        string testSetId = args[5];
        string url = args[6];

        Console.WriteLine($"[C#] Starting WCF Client...");
        Console.WriteLine($"[C#] TestSetID: {testSetId}");
        Console.WriteLine($"[C#] URL: {url}");

        try 
        {
            // Load Certificate
            var cert = new X509Certificate2(p12Path, password, X509KeyStorageFlags.Exportable);
            Console.WriteLine($"[C#] Loaded Cert: {cert.Subject}");

            // Create Binding exactly matching DIAN Policy
            // Policy: TransportBinding (HTTPS) + EndorsingSupportingTokens (X509)
            // This translates to TransportWithMessageCredential or a Custom Binding with AsymmetricSecurity in Mixed Mode
            
            // Standard approach for DIAN:
            // Custom Binding allow us to be precise about 'Strict' layout and IncludeToken params
            var binding = new CustomBinding();

            // 1. Security Element
            // DIAN requirements based on wsdl:
            // - AsymmetricSecurityBindingElement (or TransportSecurityBindingElement with Endorsing)
            // - IncludeTimestamp: True
            // - Layout: Strict
            // - AlgorithmSuite: Basic256Sha256Rsa15
            // - X509Token: IncludeToken.AlwaysToRecipient
            
            // Use TransportSecurityBindingElement because the transport is HTTPS (TransportBinding policy)
            // And add the Certificate as an "Endorsing Supporting Token"
            var security = SecurityBindingElement.CreateCertificateOverTransportBindingElement(MessageSecurityVersion.WSSecurity11WSTrust13WSSecureConversation13WSSecurityPolicy12BasicSecurityProfile10);
            
            // Crucial: DIAN uses Strict Layout
            security.SecurityHeaderLayout = SecurityHeaderLayout.Strict;
            
            // Crucial: Include Timestamp
            security.IncludeTimestamp = true;
            
            // Crucial: Key Identifier - Thumbprint? The WSDL says Thumbprint.
            // .NET defaults to KeyIdentifier for Endorsing. We might need to tweak this if it sends IssuerSerial.
            // But usually CreateCertificateOverTransportBindingElement handles the IncludeToken=AlwaysToRecipient correctly.
            
            security.DefaultAlgorithmSuite = SecurityAlgorithmSuite.Basic256Sha256;

            binding.Elements.Add(security);

            // 2. Encoding Element (SOAP 1.2)
            var encoding = new TextMessageEncodingBindingElement(MessageVersion.Soap12WSAddressing10, System.Text.Encoding.UTF8);
            binding.Elements.Add(encoding);

            // 3. Transport Element (HTTPS)
            var transport = new HttpsTransportBindingElement();
            transport.MaxReceivedMessageSize = 2147483647;
            binding.Elements.Add(transport);

            // Create Endpoint Address
            var endpointAddress = new EndpointAddress(url);

            // Create Channel
            var factory = new ChannelFactory<IWcfDianCustomerServices>(binding, endpointAddress);
            
            // Set Credentials
            factory.Credentials.ClientCertificate.Certificate = cert;
            
            // Add Inspector to capture raw XML (must be added to factory endpoint)
            factory.Endpoint.EndpointBehaviors.Add(new InspectorBehavior());
            
            // Create Client Proxy
            var client = factory.CreateChannel();

            // Prepare Request
            var requestBody = new SendTestSetAsyncRequestBody
            {
                fileName = fileName,
                contentFile = zipContent,
                testSetId = testSetId
            };
            var request = new SendTestSetAsyncRequest { Body = requestBody };

            // Call Service
            Console.WriteLine("[C#] Invoking SendTestSetAsync...");
            try
            {
                var response = await client.SendTestSetAsync(request);
                Console.WriteLine($"[C#] ZipKey: {response.Body.SendTestSetAsyncResult.ZipKey}");
            }
            catch (Exception ex)
            {
                // Verify if it's deserialization error, but we might have already printed the response in inspector
                Console.WriteLine("[C#] Exception (likely deserialization, check XML above): " + ex.Message);
            }

            ((IClientChannel)client).Close();
        }
        catch (Exception ex)
        {
            Console.WriteLine("[C#] CRITICAL ERROR: " + ex.Message);
            if (ex.InnerException != null)
                Console.WriteLine("[C#] Inner: " + ex.InnerException.Message);
        }
    }
}

public class InspectorBehavior : System.ServiceModel.Description.IEndpointBehavior
{
    public void AddBindingParameters(System.ServiceModel.Description.ServiceEndpoint endpoint, System.ServiceModel.Channels.BindingParameterCollection bindingParameters) { }
    public void ApplyClientBehavior(System.ServiceModel.Description.ServiceEndpoint endpoint, System.ServiceModel.Dispatcher.ClientRuntime clientRuntime)
    {
        clientRuntime.ClientMessageInspectors.Add(new XmlInspector());
    }
    public void ApplyDispatchBehavior(System.ServiceModel.Description.ServiceEndpoint endpoint, System.ServiceModel.Dispatcher.EndpointDispatcher endpointDispatcher) { }
    public void Validate(System.ServiceModel.Description.ServiceEndpoint endpoint) { }
}

public class XmlInspector : System.ServiceModel.Dispatcher.IClientMessageInspector
{
// ... (previous code)

    public void AfterReceiveReply(ref System.ServiceModel.Channels.Message reply, object correlationState)
    {
        // Create a buffer to read the message without consuming it
        var buffer = reply.CreateBufferedCopy(int.MaxValue);
        reply = buffer.CreateMessage();
        var msg = buffer.CreateMessage();
        
        var reader = msg.GetReaderAtBodyContents();
        string content = reader.ReadOuterXml();
        
        // Manual parsing to avoid WCF deserialization headaches with namespaces
        try 
        {
            var doc = new System.Xml.XmlDocument();
            doc.LoadXml(content);
            
            var nsmgr = new System.Xml.XmlNamespaceManager(doc.NameTable);
            nsmgr.AddNamespace("b", "http://schemas.datacontract.org/2004/07/UploadDocumentResponse");
            nsmgr.AddNamespace("c", "http://schemas.datacontract.org/2004/07/XmlParamsResponseTrackId");
            
            var zipKeyNode = doc.SelectSingleNode("//b:ZipKey", nsmgr);
            var successNode = doc.SelectSingleNode("//c:Success", nsmgr);
            var messageNode = doc.SelectSingleNode("//c:ProcessedMessage", nsmgr);
            var docKeyNode = doc.SelectSingleNode("//c:DocumentKey", nsmgr);

            string zipKey = zipKeyNode?.InnerText ?? "";
            string success = successNode?.InnerText ?? "false";
            string message = messageNode?.InnerText ?? "";
            string docKey = docKeyNode?.InnerText ?? "";

            // Create simple JSON output
            string json = $"{{ \"success\": {success.ToLower()}, \"message\": \"{Escape(message)}\", \"zipKey\": \"{zipKey}\", \"documentKey\": \"{docKey}\" }}";
            
            Console.WriteLine("---JSON_START---");
            Console.WriteLine(json);
            Console.WriteLine("---JSON_END---");
        }
        catch (Exception ex)
        {
            Console.WriteLine("XML_PARSE_ERROR: " + ex.Message);
        }
    }

    private string Escape(string s)
    {
        if (s == null) return "";
        return s.Replace("\"", "\\\"").Replace("\r", "").Replace("\n", "");
    }

    public object BeforeSendRequest(ref System.ServiceModel.Channels.Message request, System.ServiceModel.IClientChannel channel)
    {
        return null;
    }
}
